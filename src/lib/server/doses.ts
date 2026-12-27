import type { Firestore } from "firebase-admin/firestore";
import { format, addDays, parseISO, differenceInCalendarDays, max, min } from "date-fns";
import { dosesFromToday, localDate, localTime } from "@/lib/intervalDoses";
import { HttpError } from "@/lib/server/auth";

// Maximum days into the future we'll pre-generate logs for open-ended medications
const MAX_FUTURE_DAYS = 90;
// Doses are topped up when they do not reach this many days ahead
const TOP_UP_DAYS = 30;

export interface MedData {
    patient_id: string;
    group_id: string;
    times: string[];
    name: string;
    dosage: string;
    frequency: string;
    interval_hours?: number | null;
    first_dose_at?: string | null;
    notes?: string | null;
    start_date: string;   // "yyyy-MM-dd"
    end_date?: string | null;
    [key: string]: unknown;
}

interface Dose {
    scheduled_date: string;
    scheduled_time: string;
    scheduled_at?: string;   // exact ISO, only for interval meds
}

/** Every dose a medication should have from today on, keyed by log id. */
export type Schedule = Map<string, Dose>;

/**
 * Compute the range of dates to generate logs for:
 *   - Start: max(medication.start_date, today)
 *   - End:   min(medication.end_date, today + MAX_FUTURE_DAYS)
 *   Weekly medications keep only the weekday of start_date.
 *   Returns an array of "yyyy-MM-dd" strings.
 */
function buildDateRange(medData: MedData): string[] {
    const today = parseISO(localDate(new Date()));
    const horizon = addDays(today, MAX_FUTURE_DAYS);
    const firstDay = parseISO(medData.start_date);

    const startDate = max([firstDay, today]);
    const endDate = medData.end_date ? min([parseISO(medData.end_date), horizon]) : horizon;
    if (!(endDate >= startDate)) return [];

    const totalDays = differenceInCalendarDays(endDate, startDate) + 1;
    return Array.from({ length: totalDays }, (_, i) => addDays(startDate, i))
        .filter((day) => medData.frequency !== "weekly" || differenceInCalendarDays(day, firstDay) % 7 === 0)
        .map((day) => format(day, "yyyy-MM-dd"));
}

function intervalSchedule(medicationId: string, medData: MedData): Schedule {
    const hours = Number(medData.interval_hours);
    // Under one hour (or negative) the schedule would never end
    if (!(hours >= 1)) throw new HttpError(400, "interval_hours must be at least 1");
    if (!medData.first_dose_at || Number.isNaN(Date.parse(medData.first_dose_at))) {
        throw new HttpError(400, "first_dose_at must be a valid date");
    }

    const horizon = localDate(addDays(new Date(), MAX_FUTURE_DAYS));
    const lastDate = medData.end_date && medData.end_date < horizon ? medData.end_date : horizon;

    return new Map(dosesFromToday(medData.first_dose_at, hours, lastDate).map((dose) => {
        const iso = dose.toISOString();
        return [`${medicationId}_interval_${iso.replace(/[:.]/g, "-")}`, {
            scheduled_date: localDate(dose),
            scheduled_time: localTime(dose),
            scheduled_at: iso,
        }];
    }));
}

/** Throws before anything is written when the medication's data is incomplete. */
export function buildSchedule(medicationId: string, medData: MedData): Schedule {
    if (medData.frequency === "interval") return intervalSchedule(medicationId, medData);
    return new Map(buildDateRange(medData).flatMap((date) => medData.times.map((time) => [
        `${medicationId}_${date}_${time.replace(":", "")}`,
        { scheduled_date: date, scheduled_time: time },
    ] as const)));
}

/**
 * Creates the doses that do not exist yet. Existing ones are never touched.
 * When the time of a dose already given today was changed, its new time only
 * starts on the next dose day: otherwise the same dose would be asked for twice.
 */
export async function createMissingDoses(
    db: Firestore,
    medicationId: string,
    medData: MedData,
    patientName: string,
    schedule: Schedule
): Promise<number> {
    const today = localDate(new Date());
    const todaySnap = await db
        .collection("medication_logs")
        .where("medication_id", "==", medicationId)
        .where("scheduled_date", "==", today)
        .get();
    const todayIds = new Set(todaySnap.docs.map((d) => d.id));
    const givenAtOldTime = todaySnap.docs.filter((d) => d.data().completed_at && !schedule.has(d.id)).length;
    const alreadyGiven = new Set(
        [...schedule]
            .filter(([id, dose]) => dose.scheduled_date === today && !todayIds.has(id))
            .sort(([, a], [, b]) => a.scheduled_time.localeCompare(b.scheduled_time))
            .slice(0, givenAtOldTime)
            .map(([id]) => id)
    );

    const entries = [...schedule].filter(([id]) => !alreadyGiven.has(id));
    let created = 0;
    // Firestore limits a transaction to 500 writes
    for (let i = 0; i < entries.length; i += 400) {
        const chunk = entries.slice(i, i + 400);
        // Transaction: two phones may ask for the same doses at the same time
        created += await db.runTransaction(async (tx) => {
            const existing = await tx.getAll(...chunk.map(([id]) => db.collection("medication_logs").doc(id)));
            const missing = existing.flatMap((snap, j) => (snap.exists ? [] : [{ ref: snap.ref, dose: chunk[j][1] }]));
            for (const { ref, dose } of missing) {
                tx.set(ref, {
                    group_id: medData.group_id,
                    medication_id: medicationId,
                    patient_id: medData.patient_id,
                    caregiver_id: null,
                    ...dose,
                    completed_at: null,
                    created_at: new Date().toISOString(),
                    medication: {
                        ...medData,
                        id: medicationId,
                        patient: { id: medData.patient_id, name: patientName },
                    },
                });
            }
            return missing.length;
        });
    }
    return created;
}

/** True when the doses still reach far enough ahead. Costs a single read. */
export async function hasUpcomingDoses(db: Firestore, schedule: Schedule): Promise<boolean> {
    const limit = localDate(addDays(new Date(), TOP_UP_DAYS));
    const ids = [...schedule];
    if (ids.length === 0) return true;
    const [id] = ids.filter(([, dose]) => dose.scheduled_date <= limit).at(-1) ?? ids[ids.length - 1];
    return (await db.collection("medication_logs").doc(id).get()).exists;
}
