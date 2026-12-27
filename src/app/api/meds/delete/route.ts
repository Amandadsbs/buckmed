import { NextResponse } from "next/server";
import { getAdminDb } from "@/lib/firebase/admin";
import { handle, requireId, requireMedication } from "@/lib/server/auth";
import { deleteMedication } from "@/lib/server/deleteMedication";

/**
 * DELETE /api/meds/delete
 * Cascade-deletes a medication and ALL its associated medication_logs.
 * Uses Admin SDK to bypass Firestore client rules and supports batched deletes.
 */
export const DELETE = handle(async (req) => {
    const medication_id = requireId((await req.json().catch(() => ({}))).medication_id, "medication_id");
    const db = getAdminDb();

    // The medication must exist and belong to a group of the signed-in user
    const medRef = (await requireMedication(req, db, medication_id)).ref;
    const deleted_logs = await deleteMedication(db, medRef);

    return NextResponse.json({ ok: true, deleted_logs });
});
