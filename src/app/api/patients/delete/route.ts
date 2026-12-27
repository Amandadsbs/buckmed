import { NextResponse } from "next/server";
import { getAdminDb } from "@/lib/firebase/admin";
import { handle, HttpError, isMember, requireId, requireUser } from "@/lib/server/auth";
import { deleteMedication } from "@/lib/server/deleteMedication";

/**
 * DELETE /api/patients/delete
 * Deletes a patient together with their medications and doses, so that nothing
 * keeps asking for a dose of someone who is no longer there.
 */
export const DELETE = handle(async (req) => {
    const user = await requireUser(req);
    const patient_id = requireId((await req.json().catch(() => ({}))).patient_id, "patient_id");
    const db = getAdminDb();

    const patientDoc = await db.collection("patients").doc(patient_id).get();
    const group_id = patientDoc.data()?.group_id;
    if (!(await isMember(db, user.uid, group_id))) throw new HttpError(404, "Patient not found");

    const medsSnap = await db
        .collection("medications")
        .where("patient_id", "==", patient_id)
        .where("group_id", "==", group_id)
        .get();
    for (const med of medsSnap.docs) await deleteMedication(db, med.ref);

    // Last, so that a failure above can be retried
    await patientDoc.ref.delete();
    return NextResponse.json({ ok: true, deleted_medications: medsSnap.size });
});
