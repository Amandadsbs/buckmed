import { NextResponse } from "next/server";
import { getAdminDb } from "@/lib/firebase/admin";
import type { DocumentReference, Firestore, QueryDocumentSnapshot } from "firebase-admin/firestore";
import { handle, HttpError, isCron } from "@/lib/server/auth";
import { localDate, localTime } from "@/lib/intervalDoses";

/**
 * POST /api/cron/notify
 * Triggered every minute by an external cron service (e.g. cron-job.org).
 * Finds the medication logs that became due and were not announced yet, and sends
 * FCM push notifications to all caregivers in the same group.
 *
 * Authentication:
 *   Header:  Authorization: Bearer <CRON_SECRET>
 *   Without CRON_SECRET configured, every call is refused.
 */

// Doses due in the last hour that nobody was told about yet are still sent, so a
// late or less frequent cron does not lose reminders.
const LOOKBACK_MINUTES = 60;
// Firestore limits an "in" filter to 30 values
const IN_LIMIT = 30;

/** Local times ("HH:MM") of the last minutes, grouped by local date. */
function recentSlots(now = new Date()): Map<string, string[]> {
    const slots = new Map<string, string[]>();
    for (let i = 0; i < LOOKBACK_MINUTES; i++) {
        const minute = new Date(now.getTime() - i * 60_000);
        const date = localDate(minute);
        slots.set(date, [...(slots.get(date) ?? []), localTime(minute)]);
    }
    return slots;
}

async function findDueLogs(db: Firestore): Promise<QueryDocumentSnapshot[]> {
    const queries = [...recentSlots()].flatMap(([date, times]) => {
        const chunks = [];
        for (let i = 0; i < times.length; i += IN_LIMIT) {
            chunks.push(
                db.collection("medication_logs")
                    .where("scheduled_date", "==", date)
                    .where("scheduled_time", "in", times.slice(i, i + IN_LIMIT))
                    .where("completed_at", "==", null)
                    .get()
            );
        }
        return chunks;
    });
    return (await Promise.all(queries)).flatMap((snap) => snap.docs).filter((d) => !d.data().notified_at);
}

/** Reserves the reminder of a dose. False when it was given or already announced meanwhile. */
function claimReminder(db: Firestore, ref: DocumentReference): Promise<boolean> {
    return db.runTransaction(async (tx) => {
        const log = (await tx.get(ref)).data();
        if (!log || log.completed_at || log.notified_at) return false;
        tx.update(ref, { notified_at: new Date().toISOString() });
        return true;
    });
}

const notify = handle(async (req) => {
    if (!isCron(req)) throw new HttpError(401, "Unauthorized");

    const db = getAdminDb();

    // ── 1. Pending logs that became due and were not announced yet ──────────
    const dueLogs = await findDueLogs(db);

    if (dueLogs.length === 0) {
        return NextResponse.json({ ok: true, sent: 0, message: "No notifications due" });
    }

    console.log(`[cron/notify] Found ${dueLogs.length} due log(s).`);

    // ── 2. Collect unique group IDs from the due logs ───────────────────────
    const groupIds = [...new Set(dueLogs.map((d) => d.data().group_id as string).filter(Boolean))];

    if (groupIds.length === 0) {
        console.warn("[cron/notify] Due logs have no group_id set — cannot resolve caregivers.");
        return NextResponse.json({ ok: true, sent: 0, message: "No group_id on due logs" });
    }

    // ── 3. Resolve the devices of each group's members ──────────────────────
    //    A token only counts for groups its owner belongs to, so a reminder
    //    never reaches someone outside the group.
    const groupSnaps = await db.getAll(...groupIds.map((id) => db.collection("care_groups").doc(id)));
    const tokensSnap = await db.collection("fcm_tokens").get();
    const tokensByGroup = new Map<string, string[]>();
    for (const group of groupSnaps) {
        const members = new Set<string>([...(group.data()?.members ?? []), group.data()?.admin_id].filter(Boolean));
        tokensByGroup.set(
            group.id,
            tokensSnap.docs
                .map((d) => d.data() as { token?: string; caregiver_id?: string })
                .filter((t) => t.token && t.caregiver_id && members.has(t.caregiver_id))
                .map((t) => t.token as string)
        );
    }

    if ([...tokensByGroup.values()].every((t) => t.length === 0)) {
        console.warn("[cron/notify] No FCM tokens found for affected groups.");
        return NextResponse.json({ ok: true, sent: 0, message: "No FCM tokens registered" });
    }

    // ── 4. Send FCM push notification per due log ───────────────────────────
    const { getMessaging } = await import("firebase-admin/messaging");
    const messaging = getMessaging();

    let sentCount = 0;
    const errors: string[] = [];

    for (const logDoc of dueLogs) {
        const tokens = tokensByGroup.get(logDoc.data().group_id) ?? [];
        if (tokens.length === 0 || !(await claimReminder(db, logDoc.ref))) continue;

        const log = logDoc.data() as {
            scheduled_date: string;
            scheduled_time: string;
            medication: { name: string; dosage: string; patient: { name: string } };
        };

        const med = log.medication;
        const patientName = med?.patient?.name ?? "o paciente";
        const medName = med?.name ?? "Medicamento";
        const dosage = med?.dosage ?? "";

        const message: import("firebase-admin/messaging").MulticastMessage = {
            tokens,
            notification: {
                title: `💊 Hora do remédio: ${medName}`,
                body: `Dar ${dosage} de ${medName} para ${patientName}. Horário: ${log.scheduled_time}.`,
            },
            data: {
                url: "/today",
                logId: logDoc.id,
                medicationId: log.medication?.name ?? "",
                scheduledDate: log.scheduled_date,
                scheduledTime: log.scheduled_time,
            },
            android: {
                priority: "high",
                notification: {
                    channelId: "med-reminders",
                    priority: "high",
                    defaultVibrateTimings: true,
                },
            },
            apns: {
                payload: {
                    aps: {
                        sound: "default",
                        badge: 1,
                        contentAvailable: true,
                    },
                },
            },
            webpush: {
                fcmOptions: { link: "/today" },
                notification: {
                    icon: "/icons/icon-192x192.png",
                    badge: "/icons/icon-72x72.png",
                    requireInteraction: true,
                    vibrate: [200, 100, 200],
                    actions: [{ action: "open", title: "✅ Abrir App" }],
                },
            },
        };

        let delivered = 0;
        try {
            const response = await messaging.sendEachForMulticast(message);
            delivered = response.successCount;
            sentCount += delivered;

            if (response.failureCount > 0) {
                response.responses.forEach((resp, idx) => {
                    if (!resp.success) {
                        const code = resp.error?.code ?? "unknown";
                        errors.push(`token[${idx}]: ${code}`);

                        // Auto-clean permanently invalid tokens
                        if (
                            code === "messaging/registration-token-not-registered" ||
                            code === "messaging/invalid-registration-token"
                        ) {
                            db.collection("fcm_tokens")
                                .where("token", "==", tokens[idx])
                                .get()
                                .then((snap) => snap.forEach((d) => d.ref.delete()))
                                .catch((e) => console.error("[cron/notify] Token cleanup error:", e));
                        }
                    }
                });
            }
        } catch (err: any) {
            console.error("[cron/notify] FCM send error:", err.message);
            errors.push(err.message);
        }
        // Nobody received it: free the reminder for the next run
        if (delivered === 0) await logDoc.ref.update({ notified_at: null }).catch(() => undefined);
    }

    console.log(`[cron/notify] Done. Sent: ${sentCount}, Errors: ${errors.length}`);
    if (errors.length) console.warn("[cron/notify] Errors:", errors);

    return NextResponse.json({
        ok: true,
        sent: sentCount,
        dueLogs: dueLogs.length,
        errors: errors.length ? errors : undefined,
    });
});

export const POST = notify;

/** Also accepts GET so cron services that only support GET can trigger this. */
export const GET = notify;
