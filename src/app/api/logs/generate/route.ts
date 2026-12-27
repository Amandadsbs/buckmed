import { NextResponse } from "next/server";
import { getAdminDb } from "@/lib/firebase/admin";
import { handle, patientNameFor, requireId, requireMedication } from "@/lib/server/auth";
import { buildSchedule, createMissingDoses, type MedData } from "@/lib/server/doses";
import { localDate } from "@/lib/intervalDoses";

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
    const schedule = buildSchedule(medication_id, medData);
    const patientName = await patientNameFor(db, medData);
    const generated = await createMissingDoses(db, medication_id, medData, patientName, schedule);

    return NextResponse.json({ ok: true, generated });
});

/**
 * PUT /api/logs/generate
 * Full sync when a medication is edited:
 *   1. Deletes pending doses that left the schedule (time, day or period changed)
 *   2. Updates metadata (name, dosage, patient, etc.) in the pending doses kept
 *   3. Creates the doses that are missing (idempotent)
 * Doses already given, and pending doses from before today, stay as history.
 * Uses Admin SDK — bypasses Firestore client security rules.
 */
export const PUT = handle(async (req) => {
    const medication_id = requireId((await req.json().catch(() => ({}))).medication_id, "medication_id");
    const db = getAdminDb();
    const medDoc = await requireMedication(req, db, medication_id);

    const medData = medDoc.data() as MedData;
    // Built before any delete: incomplete data must not cost existing doses
    const schedule = buildSchedule(medication_id, medData);
    const patientName = await patientNameFor(db, medData);
    const today = localDate(new Date());

    const logsSnap = await db
        .collection("medication_logs")
        .where("medication_id", "==", medication_id)
        .where("completed_at", "==", null)
        .get();
    const pending = logsSnap.docs.filter((d) => d.data().scheduled_date >= today);

    let deleted = 0;
    let updated = 0;

    const BATCH_SIZE = 400;
    for (let i = 0; i < pending.length; i += BATCH_SIZE) {
        const syncBatch = db.batch();

        pending.slice(i, i + BATCH_SIZE).forEach((logDoc) => {
            const dose = schedule.get(logDoc.id);
            if (!dose) {
                syncBatch.delete(logDoc.ref);
                deleted++;
                return;
            }
            syncBatch.update(logDoc.ref, {
                // Also repairs doses saved with the server's UTC clock
                scheduled_date: dose.scheduled_date,
                scheduled_time: dose.scheduled_time,
                patient_id: medData.patient_id,
                "medication.patient_id": medData.patient_id,
                "medication.patient": { id: medData.patient_id, name: patientName },
                "medication.name": medData.name,
                "medication.dosage": medData.dosage,
                "medication.frequency": medData.frequency,
                "medication.times": medData.times,
                "medication.notes": medData.notes ?? null,
                "medication.start_date": medData.start_date,
                "medication.end_date": medData.end_date ?? null,
                "medication.interval_hours": medData.interval_hours ?? null,
                "medication.first_dose_at": medData.first_dose_at ?? null,
            });
            updated++;
        });

        await syncBatch.commit();
    }

    const created = await createMissingDoses(db, medication_id, medData, patientName, schedule);
    return NextResponse.json({ ok: true, deleted, updated, created });
});
