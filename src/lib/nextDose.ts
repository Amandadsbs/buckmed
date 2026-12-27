import { collection, getDocs, query, where } from "firebase/firestore";
import { db } from "@/lib/firebase/client";
import { nextDoses } from "@/lib/intervalDoses";

interface IntervalMed {
    id: string;
    group_id?: string;
    interval_hours?: number | null;
    first_dose_at?: string | null;
}

/**
 * Next dose of an interval medication: the first one still pending among the
 * `count` doses due from `from` on. Read from the doses themselves, so that every
 * screen and the reminder give the same answer. Null when there is none.
 */
export async function nextPendingDose(med: IntervalMed, from: Date, count: number): Promise<Date | null> {
    if (!med.first_dose_at || !med.interval_hours || !med.group_id) return null;
    const candidates = nextDoses(med.first_dose_at, med.interval_hours, count, from).map((d) => d.toISOString());
    if (candidates.length === 0) return null;

    const snap = await getDocs(query(
        collection(db, "medication_logs"),
        where("group_id", "==", med.group_id),
        where("medication_id", "==", med.id),
        where("scheduled_at", "in", candidates)   // up to 30 values
    ));
    const pending = snap.docs.map((d) => d.data()).filter((l) => !l.completed_at).map((l) => l.scheduled_at as string).sort();
    return pending[0] ? new Date(pending[0]) : null;
}
