import { NextResponse } from "next/server";
import { getAdminDb } from "@/lib/firebase/admin";
import { handle, HttpError, patientNameFor, requireId, requireMedication } from "@/lib/server/auth";
import { dosesFromToday, localDate, localTime } from "@/lib/intervalDoses";
import { format, addDays, parseISO, differenceInCalendarDays, differenceInDays, max, min } from "date-fns";

// Maximum days into the future we'll pre-generate logs for open-ended medications
const MAX_FUTURE_DAYS = 90;

interface MedData {
    patient_id: string;
    group_id: string;
    times: string[];
    name: string;
    dosage: string;
    frequency: string;
    interval_hours?: number | null;
    first_dose_at?: string | null;
    next_dose_at?: string | null;
    notes?: string | null;
    start_date: string;   // "yyyy-MM-dd"
    end_date?: string | null;
    [key: string]: unknown;
}

/**
 * Compute the range of dates to generate logs for:
 *   - Start: max(medication.start_date, today)
 *   - End:   min(medication.end_date, today + MAX_FUTURE_DAYS)
 *   Weekly medications keep only the weekday of start_date.
 *   Returns an array of "yyyy-MM-dd" strings.
 */
function buildDateRange(medData: MedData): string[] {
    const today = parseISO(localDate(new Date()));

    const startDate = max([parseISO(medData.start_date), today]);

    let endDate: Date;
    if (medData.end_date) {
        endDate = min([parseISO(medData.end_date), addDays(today, MAX_FUTURE_DAYS)]);
    } else {
        endDate = addDays(today, MAX_FUTURE_DAYS);
    }

    if (endDate < startDate) return [];

    const totalDays = differenceInDays(endDate, startDate) + 1;
    const days = Array.from({ length: totalDays }, (_, i) => addDays(startDate, i));
    const firstDay = parseISO(medData.start_date);
    return days
        .filter((day) => medData.frequency !== "weekly" || differenceInCalendarDays(day, firstDay) % 7 === 0)
        .map((day) => format(day, "yyyy-MM-dd"));
}

/**
 * Doses of an interval medication from today on, keyed by log id.
 * Throws before anything is written when the interval data is incomplete.
 */
function intervalLogs(medicationId: string, medData: MedData, patientName: string) {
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
            group_id: medData.group_id,
            medication_id: medicationId,
            patient_id: medData.patient_id,
            caregiver_id: null,
            scheduled_date: localDate(dose),
            scheduled_time: localTime(dose),
            scheduled_at: iso,   // exact ISO for interval meds
            completed_at: null,
            created_at: new Date().toISOString(),
            medication: {
                ...medData,
                id: medicationId,
                patient: { id: medData.patient_id, name: patientName },
            },
        }];
    }));
}

/** Creates the interval doses that do not exist yet. Existing ones are never touched. */
async function createIntervalLogs(db: FirebaseFirestore.Firestore, logs: ReturnType<typeof intervalLogs>) {
    const entries = [...logs];
    let created = 0;
    for (let i = 0; i < entries.length; i += 400) {
        const chunk = entries.slice(i, i + 400);
        const existing = await db.getAll(...chunk.map(([id]) => db.collection("medication_logs").doc(id)));
        const batch = db.batch();
        existing.forEach((snap, j) => {
            if (snap.exists) return;
            batch.set(snap.ref, chunk[j][1]);
            created++;
        });
        await batch.commit();
    }
    return created;
}

/**
 * POST /api/logs/generate
 * Generates medication_logs for a medication for all days within its date range.
 * Respects start_date and end_date fields. Idempotent — skips existing documents.
 * Allowed for members of the medication's group and for the cron (CRON_SECRET).
 */
export const POST = handle(async (req) => {
    const medication_id = requireId((await req.json().catch(() => ({}))).medication_id, "medication_id");
    const db = getAdminDb();
    const medDoc = await requireMedication(req, db, medication_id, { allowCron: true });

    const medData = medDoc.data() as MedData;

    const patientName = await patientNameFor(db, medData);

    // ── INTERVAL MEDICATION ─────────────────────────────────────────────────
    if (medData.frequency === "interval") {
        const generated = await createIntervalLogs(db, intervalLogs(medication_id, medData, patientName));
        return NextResponse.json({ ok: true, generated, type: "interval" });
    }

    // ── DAILY MEDICATION ────────────────────────────────────────────────────
    const dates = buildDateRange(medData);
    if (dates.length === 0) {
        return NextResponse.json({ ok: true, generated: 0, reason: "no dates in range" });
    }

    // Firestore batch limit is 500 — chunk if needed
    const BATCH_SIZE = 400;
    let total = 0;

    for (let i = 0; i < dates.length; i += BATCH_SIZE) {
        const chunk = dates.slice(i, i + BATCH_SIZE);
        const batch = db.batch();
        let count = 0;

        for (const date of chunk) {
            for (const time of medData.times) {
                const logId = `${medication_id}_${date}_${time.replace(":", "")}`;
                const logRef = db.collection("medication_logs").doc(logId);
                const existing = await logRef.get();
                if (!existing.exists) {
                    batch.set(logRef, {
                        group_id: medData.group_id,
                        medication_id,
                        patient_id: medData.patient_id,
                        caregiver_id: null,
                        scheduled_date: date,
                        scheduled_time: time,
                        completed_at: null,
                        created_at: new Date().toISOString(),
                        medication: {
                            ...medData,
                            id: medication_id,
                            patient: { id: medData.patient_id, name: patientName },
                        },
                    });
                    count++;
                }
            }
        }

        if (count > 0) await batch.commit();
        total += count;
    }

    return NextResponse.json({ ok: true, generated: total, days: dates.length });
});

/**
 * PUT /api/logs/generate
 * Full sync when a medication is edited:
 *   1. Deletes pending logs for times that were REMOVED
 *   2. Updates metadata (name, dosage, etc.) in pending logs for KEPT times
 *   3. Creates new logs for ADDED times or dates (idempotent)
 * Interval medications follow the same steps, matching by exact dose instead of
 * by time of day. Pending doses from before today stay as history.
 * Uses Admin SDK — bypasses Firestore client security rules.
 */
export const PUT = handle(async (req) => {
    const medication_id = requireId((await req.json().catch(() => ({}))).medication_id, "medication_id");
    const db = getAdminDb();
    const medDoc = await requireMedication(req, db, medication_id);

    const medData = medDoc.data() as MedData;
    const patientName = await patientNameFor(db, medData);
    const isInterval = medData.frequency === "interval";
    // Built before any delete: incomplete interval data must not cost existing doses
    const schedule = isInterval ? intervalLogs(medication_id, medData, patientName) : null;
    const isWeekly = medData.frequency === "weekly";
    const dates = isInterval ? [] : buildDateRange(medData);
    const newTimesSet = new Set<string>(medData.times);
    const today = localDate(new Date());

    // Sync existing pending logs
    const logsSnap = await db
        .collection("medication_logs")
        .where("medication_id", "==", medication_id)
        .where("completed_at", "==", null)
        .get();

    let deleted = 0;
    let updated = 0;

    if (!logsSnap.empty) {
        const BATCH_SIZE = 400;
        const docs = logsSnap.docs;

        for (let i = 0; i < docs.length; i += BATCH_SIZE) {
            const chunk = docs.slice(i, i + BATCH_SIZE);
            const syncBatch = db.batch();

            chunk.forEach((logDoc) => {
                const log = logDoc.data();
                const dose = schedule?.get(logDoc.id);
                // Interval and weekly: older pending doses are history
                if ((isInterval || isWeekly || log.scheduled_at) && log.scheduled_date < today) return;

                const keep = isInterval ? !!dose : !log.scheduled_at
                    && newTimesSet.has(log.scheduled_time)
                    && (!isWeekly || dates.includes(log.scheduled_date));
                if (!keep) {
                    syncBatch.delete(logDoc.ref);
                    deleted++;
                } else {
                    syncBatch.update(logDoc.ref, {
                        // Also repairs doses saved with the server's UTC clock
                        ...(dose && { scheduled_date: dose.scheduled_date, scheduled_time: dose.scheduled_time }),
                        "medication.name": medData.name,
                        "medication.dosage": medData.dosage,
                        "medication.frequency": medData.frequency,
                        "medication.times": medData.times,
                        "medication.notes": medData.notes ?? null,
                        "medication.start_date": medData.start_date,
                        "medication.end_date": medData.end_date ?? null,
                        "medication.interval_hours": medData.interval_hours ?? null,
                        "medication.first_dose_at": medData.first_dose_at ?? null,
                        "medication.next_dose_at": medData.next_dose_at ?? null,
                    });
                    updated++;
                }
            });

            await syncBatch.commit();
        }
    }

    if (schedule) {
        const created = await createIntervalLogs(db, schedule);
        return NextResponse.json({ ok: true, deleted, updated, created, type: "interval" });
    }

    // Create new logs for the full date range (idempotent)
    let created = 0;

    const BATCH_SIZE = 400;
    for (let i = 0; i < dates.length; i += BATCH_SIZE) {
        const chunk = dates.slice(i, i + BATCH_SIZE);
        const createBatch = db.batch();
        let count = 0;

        for (const date of chunk) {
            for (const time of medData.times) {
                const logId = `${medication_id}_${date}_${time.replace(":", "")}`;
                const logRef = db.collection("medication_logs").doc(logId);
                const existing = await logRef.get();
                if (!existing.exists) {
                    createBatch.set(logRef, {
                        group_id: medData.group_id,
                        medication_id,
                        patient_id: medData.patient_id,
                        caregiver_id: null,
                        scheduled_date: date,
                        scheduled_time: time,
                        completed_at: null,
                        created_at: new Date().toISOString(),
                        medication: {
                            ...medData,
                            id: medication_id,
                            patient: { id: medData.patient_id, name: patientName },
                        },
                    });
                    count++;
                }
            }
        }

        if (count > 0) await createBatch.commit();
        created += count;
    }

    return NextResponse.json({ ok: true, deleted, updated, created, days: dates.length });
});
