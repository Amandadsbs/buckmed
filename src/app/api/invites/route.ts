import { NextResponse } from "next/server";
import { FieldValue, type DocumentData } from "firebase-admin/firestore";
import { getAdminDb } from "@/lib/firebase/admin";
import { handle, HttpError, requireId, requireUser } from "@/lib/server/auth";

const EXPIRED = "Convite expirado ou já utilizado.";

function linkIsOpen(invite: DocumentData): boolean {
    const expires = invite.expires_at?.toDate?.() as Date | undefined;
    return invite.status === "active" && !!expires && expires > new Date();
}

/**
 * GET /api/invites?token=...  Group name behind an invite link. The token is the secret.
 * GET /api/invites            Pending e-mail invites of the signed-in user (verified e-mail only).
 */
export const GET = handle(async (req) => {
    const db = getAdminDb();
    const groupName = async (id: string) =>
        (await db.collection("care_groups").doc(id).get()).data()?.name as string | undefined;

    const token = req.nextUrl.searchParams.get("token");
    if (token !== null) {
        const invite = (await db.collection("group_invites").doc(requireId(token, "token")).get()).data();
        if (!invite) throw new HttpError(404, "Convite não encontrado.");
        if (!linkIsOpen(invite)) throw new HttpError(410, EXPIRED);
        const name = await groupName(invite.group_id);
        if (!name) throw new HttpError(404, "Convite não encontrado.");
        return NextResponse.json({ group_id: invite.group_id, group_name: name });
    }

    const user = await requireUser(req);
    if (!user.email || !user.email_verified) return NextResponse.json({ invites: [] });

    const snap = await db
        .collection("pending_invites")
        .where("email", "==", user.email.toLowerCase())
        .where("status", "==", "pending")
        .get();

    const invites = await Promise.all(
        snap.docs.map(async (d) => ({
            id: d.id,
            group_id: d.data().group_id,
            group_name: (await groupName(d.data().group_id)) ?? "Grupo Desconhecido",
        }))
    );
    return NextResponse.json({ invites });
});

/**
 * POST /api/invites
 *   { token }                         accept an invite link
 *   { invite_id, action: "accept" }   accept an e-mail invite
 *   { invite_id, action: "decline" }  decline an e-mail invite
 */
export const POST = handle(async (req) => {
    const user = await requireUser(req);
    const body = await req.json().catch(() => ({}));
    const db = getAdminDb();

    const byLink = body.token !== undefined;
    const inviteRef = byLink
        ? db.collection("group_invites").doc(requireId(body.token, "token"))
        : db.collection("pending_invites").doc(requireId(body.invite_id, "invite_id"));

    if (!byLink && body.action !== "accept" && body.action !== "decline") {
        throw new HttpError(400, "action required");
    }

    const groupId = await db.runTransaction(async (tx) => {
        const invite = (await tx.get(inviteRef)).data();

        // Same answer for "does not exist" and "is not yours".
        const mine = byLink || (user.email_verified && !!user.email && invite?.email === user.email.toLowerCase());
        if (!invite || !mine) throw new HttpError(404, "Convite não encontrado.");
        if (byLink ? !linkIsOpen(invite) : invite.status !== "pending") throw new HttpError(410, EXPIRED);

        if (!byLink && body.action === "decline") {
            tx.update(inviteRef, { status: "rejected", rejected_by: user.uid });
            return null;
        }

        const groupRef = db.collection("care_groups").doc(invite.group_id);
        if (!(await tx.get(groupRef)).exists) throw new HttpError(404, "Grupo não encontrado.");

        tx.update(groupRef, { members: FieldValue.arrayUnion(user.uid) });
        tx.set(
            db.collection("users").doc(user.uid),
            { id: user.uid, groups: FieldValue.arrayUnion(groupRef.id), active_group: groupRef.id },
            { merge: true }
        );
        tx.update(
            inviteRef,
            byLink
                ? { status: "used", used_by: user.uid, used_at: new Date().toISOString() }
                : { status: "accepted", accepted_by: user.uid }
        );
        return groupRef.id;
    });

    return NextResponse.json({ ok: true, group_id: groupId });
});
