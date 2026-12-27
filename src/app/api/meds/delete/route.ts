import { NextResponse } from "next/server";
import { getAdminDb } from "@/lib/firebase/admin";
import { handle, requireId, requireMedication } from "@/lib/server/auth";

/**
 * DELETE /api/meds/delete
 * Cascade-deletes a medication and ALL its associated medication_logs.
 * Uses Admin SDK to bypass Firestore client rules and supports batched deletes.
 */
export const DELETE = handle(async (req) => {
    const medication_id = requireId((await req.json().catch(() => ({}))).medication_id, "medication_id");
    const db = getAdminDb();

    // 1. The medication must exist and belong to a group of the signed-in user
    const medRef = (await requireMedication(req, db, medication_id)).ref;

    // 2. Find all associated logs (both pending and completed)
    const logsSnap = await db
        .collection("medication_logs")
        .where("medication_id", "==", medication_id)
        .get();

    const totalLogs = logsSnap.size;
    console.log(`[cascade-delete] Deleting ${totalLogs} logs for medication ${medication_id}`);

    // 3. Delete logs in batches of 400 (Firestore max batch = 500)
    const BATCH_SIZE = 400;
    for (let i = 0; i < logsSnap.docs.length; i += BATCH_SIZE) {
        const chunk = logsSnap.docs.slice(i, i + BATCH_SIZE);
        const batch = db.batch();
        chunk.forEach((d) => batch.delete(d.ref));
        await batch.commit();
    }

    // 4. Delete the medication document itself
    await medRef.delete();

    console.log(`[cascade-delete] ✅ Medication ${medication_id} + ${totalLogs} logs deleted`);
    return NextResponse.json({ ok: true, deleted_logs: totalLogs });
});
