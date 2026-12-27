import { NextResponse } from "next/server";
import { getAdminDb } from "@/lib/firebase/admin";
import { handle, HttpError, isCron } from "@/lib/server/auth";

/**
 * GET /api/meds/active
 * Returns all medications that are still active (no end_date or end_date >= today).
 * Used by the standalone cron script at midnight to generate daily logs.
 *
 * Requires header: Authorization: Bearer {CRON_SECRET}
 */
export const GET = handle(async (req) => {
    if (!isCron(req)) throw new HttpError(401, "Unauthorized");

    const db = getAdminDb();
    const today = new Date().toISOString().split("T")[0];

    // Firestore doesn't support OR queries natively; use two queries + merge
    const [noEndSnap, futureEndSnap] = await Promise.all([
        db.collection("medications").where("end_date", "==", null).get(),
        db.collection("medications").where("end_date", ">=", today).get(),
    ]);

    const meds = [
        ...noEndSnap.docs.map((d) => ({ id: d.id })),
        ...futureEndSnap.docs.map((d) => ({ id: d.id })),
    ];

    // Deduplicate (in case a doc matches both somehow – shouldn't happen, but safe)
    const seen = new Set<string>();
    const unique = meds.filter((m) => {
        if (seen.has(m.id)) return false;
        seen.add(m.id);
        return true;
    });

    return NextResponse.json({ ok: true, meds: unique });
});
