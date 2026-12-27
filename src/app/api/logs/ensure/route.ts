import { NextResponse } from "next/server";
import { getAdminDb } from "@/lib/firebase/admin";
import { handle, HttpError, isMember, requireId, requireUser } from "@/lib/server/auth";
import { buildSchedule, createMissingDoses, hasUpcomingDoses, type MedData } from "@/lib/server/doses";
import { localDate } from "@/lib/intervalDoses";

/**
 * POST /api/logs/ensure
 * Called when the checklist opens: tops up the doses of the group's active
 * medications, so that continuous ones never run out, even without the cron.
 * `failed` lists the medications whose data is incomplete.
 */
export const POST = handle(async (req) => {
    const user = await requireUser(req);
    const group_id = requireId((await req.json().catch(() => ({}))).group_id, "group_id");
    const db = getAdminDb();
    if (!(await isMember(db, user.uid, group_id))) throw new HttpError(404, "Group not found");

    const [medsSnap, patientsSnap] = await Promise.all([
        db.collection("medications").where("group_id", "==", group_id).get(),
        db.collection("patients").where("group_id", "==", group_id).get(),
    ]);
    const patientNames = new Map(patientsSnap.docs.map((d) => [d.id, d.data().name as string]));
    const today = localDate(new Date());

    const failed: string[] = [];
    let created = 0;

    await Promise.all(medsSnap.docs.map(async (medDoc) => {
        const medData = medDoc.data() as MedData;
        const patientName = patientNames.get(medData.patient_id);
        // Finished, or left behind by a patient deleted in the past
        if (patientName === undefined || (medData.end_date && medData.end_date < today)) return;
        try {
            const schedule = buildSchedule(medDoc.id, medData);
            if (await hasUpcomingDoses(db, schedule)) return;
            const count = await createMissingDoses(db, medDoc.id, medData, patientName, schedule);
            created += count;   // apart from the await: the medications run in parallel
        } catch (err) {
            console.error(`[logs/ensure] Medication ${medDoc.id}:`, err instanceof HttpError ? err.message : err);
            failed.push(medData.name);
        }
    }));

    return NextResponse.json({ ok: true, created, failed });
});
