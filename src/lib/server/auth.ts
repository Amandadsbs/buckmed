import { timingSafeEqual } from "crypto";
import { NextRequest, NextResponse } from "next/server";
import type { DecodedIdToken } from "firebase-admin/auth";
import type { Firestore } from "firebase-admin/firestore";
import { getAdminAuth } from "@/lib/firebase/admin";

/** Error with an HTTP status, turned into a response by `handle`. */
export class HttpError extends Error {
    constructor(public status: number, message: string) {
        super(message);
    }
}

function bearer(req: NextRequest): string {
    const header = req.headers.get("authorization") ?? "";
    return header.startsWith("Bearer ") ? header.slice(7) : "";
}

/** True only when CRON_SECRET is set and matches. Without the secret, nobody passes. */
export function isCron(req: NextRequest): boolean {
    const expected = Buffer.from(process.env.CRON_SECRET ?? "");
    const received = Buffer.from(bearer(req));
    return expected.length > 0 && expected.length === received.length && timingSafeEqual(expected, received);
}

export async function requireUser(req: NextRequest): Promise<DecodedIdToken> {
    const token = bearer(req);
    if (!token) throw new HttpError(401, "Unauthorized");
    try {
        return await getAdminAuth().verifyIdToken(token);
    } catch {
        throw new HttpError(401, "Unauthorized");
    }
}

/** Document IDs come from the client: refuse anything that is not a plain ID. */
export function requireId(value: unknown, name: string): string {
    if (typeof value !== "string" || !/^[A-Za-z0-9_-]{1,200}$/.test(value)) {
        throw new HttpError(400, `${name} required`);
    }
    return value;
}

export async function isMember(db: Firestore, uid: string, groupId: unknown): Promise<boolean> {
    if (typeof groupId !== "string" || !groupId) return false;
    const group = (await db.collection("care_groups").doc(groupId).get()).data();
    return !!group && (group.admin_id === uid || (group.members ?? []).includes(uid));
}

/** Loads a medication, or answers 404 both when it does not exist and when it is someone else's. */
export async function requireMedication(
    req: NextRequest,
    db: Firestore,
    medicationId: string,
    { allowCron = false } = {}
) {
    const user = allowCron && isCron(req) ? null : await requireUser(req);
    const doc = await db.collection("medications").doc(medicationId).get();
    if (!doc.exists || (user && !(await isMember(db, user.uid, doc.data()?.group_id)))) {
        throw new HttpError(404, "Medication not found");
    }
    return doc;
}

/** Name of the medication's patient, only when both belong to the same group. */
export async function patientNameFor(
    db: Firestore,
    med: { patient_id?: string; group_id?: string }
): Promise<string> {
    if (!med.patient_id) return "Unknown Patient";
    const patient = (await db.collection("patients").doc(med.patient_id).get()).data();
    return patient && patient.group_id === med.group_id ? patient.name : "Unknown Patient";
}

export function handle(fn: (req: NextRequest) => Promise<NextResponse>) {
    return async (req: NextRequest) => {
        try {
            return await fn(req);
        } catch (err) {
            if (err instanceof HttpError) {
                return NextResponse.json({ error: err.message }, { status: err.status });
            }
            console.error(`[${req.method} ${new URL(req.url).pathname}]`, err);
            return NextResponse.json({ error: "Internal error" }, { status: 500 });
        }
    };
}
