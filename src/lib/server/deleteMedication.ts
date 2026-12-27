import type { DocumentReference, Firestore } from "firebase-admin/firestore";

/** Deletes a medication and ALL its doses, given or pending. The caller checks access. */
export async function deleteMedication(db: Firestore, medRef: DocumentReference): Promise<number> {
    const logsSnap = await db
        .collection("medication_logs")
        .where("medication_id", "==", medRef.id)
        .get();

    // Batches of 400 (Firestore max batch = 500)
    const BATCH_SIZE = 400;
    for (let i = 0; i < logsSnap.docs.length; i += BATCH_SIZE) {
        const batch = db.batch();
        logsSnap.docs.slice(i, i + BATCH_SIZE).forEach((d) => batch.delete(d.ref));
        await batch.commit();
    }

    // Last, so that a failure above can be retried
    await medRef.delete();
    return logsSnap.size;
}
