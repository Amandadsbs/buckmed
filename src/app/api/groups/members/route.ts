import { NextResponse } from "next/server";
import { FieldValue } from "firebase-admin/firestore";
import { getAdminDb } from "@/lib/firebase/admin";
import { handle, HttpError, requireId, requireUser } from "@/lib/server/auth";

/** DELETE /api/groups/members { group_id, uid }: the admin removes a caregiver. */
export const DELETE = handle(async (req) => {
    const user = await requireUser(req);
    const body = await req.json().catch(() => ({}));
    const groupId = requireId(body.group_id, "group_id");
    const uid = requireId(body.uid, "uid");

    const db = getAdminDb();
    const groupRef = db.collection("care_groups").doc(groupId);
    const userRef = db.collection("users").doc(uid);

    await db.runTransaction(async (tx) => {
        const [group, member] = await Promise.all([tx.get(groupRef), tx.get(userRef)]);
        if (!group.exists || group.data()?.admin_id !== user.uid) throw new HttpError(403, "Forbidden");
        if (uid === user.uid) throw new HttpError(400, "O administrador não pode sair do próprio grupo.");

        tx.update(groupRef, { members: FieldValue.arrayRemove(uid) });
        if (member.exists) {
            const rest = ((member.data()?.groups ?? []) as string[]).filter((g) => g !== groupId);
            tx.update(userRef, {
                groups: rest,
                ...(member.data()?.active_group === groupId ? { active_group: rest[0] ?? null } : {}),
            });
        }
    });

    return NextResponse.json({ ok: true });
});
