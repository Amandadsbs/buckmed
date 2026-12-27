import * as admin from "firebase-admin";
import { onSchedule } from "firebase-functions/v2/scheduler";
import { logger } from "firebase-functions/v2";

// ─── Initialize Admin SDK ─────────────────────────────────────────────────────
// When running in Cloud Functions environment, admin.initializeApp() uses
// Application Default Credentials automatically – no explicit config needed.
if (!admin.apps.length) {
    admin.initializeApp();
}

const db = admin.firestore();
const messaging = admin.messaging();

// ─── Types ─────────────────────────────────────────────────────────────────────
interface MedicationLog {
    group_id: string;
    medication_id: string;
    patient_id: string;
    caregiver_id: string | null;
    scheduled_date: string;
    scheduled_time: string;
    completed_at: string | null;
    medication: {
        name: string;
        dosage: string;
        patient?: { name: string };
    };
}

interface FcmToken {
    token: string;
    caregiver_id: string;
    updated_at: admin.firestore.Timestamp;
}

// ─── Due reminders ────────────────────────────────────────────────────────────
// Same rules as src/app/api/cron/notify/route.ts, which this package cannot import.

const TIME_ZONE = "America/Sao_Paulo";
const dateFormat = new Intl.DateTimeFormat("sv-SE", { timeZone: TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit" });
const timeFormat = new Intl.DateTimeFormat("sv-SE", { timeZone: TIME_ZONE, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const localDate = (d: Date) => dateFormat.format(d);
const localTime = (d: Date) => timeFormat.format(d);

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

async function findDueLogs(): Promise<admin.firestore.QueryDocumentSnapshot[]> {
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
function claimReminder(ref: admin.firestore.DocumentReference): Promise<boolean> {
    return db.runTransaction(async (tx) => {
        const log = (await tx.get(ref)).data();
        if (!log || log.completed_at || log.notified_at) return false;
        tx.update(ref, { notified_at: new Date().toISOString() });
        return true;
    });
}

// ─── Scheduled Push Notification Function ─────────────────────────────────────
/**
 * `sendMedicationReminders`
 *
 * Runs every minute via Cloud Scheduler (cron).
 * Finds the pending medication logs that became due in the last hour and were
 * not announced yet (`notified_at`), so a late run does not lose reminders.
 * Then pushes FCM notifications to the devices of each log's care group.
 *
 * Memory: 256MB  Timeout: 60s  Region: us-central1
 */
export const sendMedicationReminders = onSchedule(
    {
        // Every minute, as the notifications screen promises
        schedule: "* * * * *",
        timeZone: "America/Sao_Paulo", // Update to your local timezone
        region: "us-central1",
        memory: "256MiB",
        timeoutSeconds: 60,
    },
    async (_event) => {
        // ── 1. Pending logs that became due and were not announced yet ───────
        const dueLogs = await findDueLogs();

        if (dueLogs.length === 0) return;

        logger.info(`[sendMedicationReminders] Found ${dueLogs.length} due log(s).`);

        // ── 2. Fetch all registered FCM tokens ───────────────────────────────
        const tokensSnap = await db.collection("fcm_tokens").get();

        if (tokensSnap.empty) {
            logger.warn("[sendMedicationReminders] No FCM tokens registered.");
            return;
        }

        // A token only counts for groups its owner belongs to
        const tokensByGroup = new Map<string, string[]>();
        const groupIds = new Set(dueLogs.map((d) => (d.data() as MedicationLog).group_id).filter(Boolean));
        for (const groupId of groupIds) {
            const group = (await db.collection("care_groups").doc(groupId).get()).data();
            const members = new Set<string>([...(group?.members ?? []), group?.admin_id].filter(Boolean));
            tokensByGroup.set(
                groupId,
                tokensSnap.docs
                    .map((d) => d.data() as FcmToken)
                    .filter((t) => t.token && members.has(t.caregiver_id))
                    .map((t) => t.token)
            );
        }

        // ── 3. Send a multicast notification per due log ─────────────────────
        let totalSent = 0;
        let totalFailed = 0;

        for (const logDoc of dueLogs) {
            const log = logDoc.data() as MedicationLog;
            const tokens = tokensByGroup.get(log.group_id) ?? [];
            if (tokens.length === 0 || !(await claimReminder(logDoc.ref))) continue;
            const medName = log.medication?.name ?? "Medicamento";
            const dosage = log.medication?.dosage ?? "";
            const patientName = log.medication?.patient?.name ?? "o paciente";

            const message: admin.messaging.MulticastMessage = {
                tokens,
                notification: {
                    title: `💊 Hora do remédio: ${medName}`,
                    body: `Dar ${dosage} de ${medName} para ${patientName}. Horário: ${log.scheduled_time}.`,
                },
                data: {
                    url: "/today",
                    logId: logDoc.id,
                    medicationId: log.medication_id,
                    scheduledDate: log.scheduled_date,
                    scheduledTime: log.scheduled_time,
                },
                android: {
                    priority: "high",
                    notification: {
                        channelId: "med-reminders",
                        priority: "high",
                        defaultVibrateTimings: true,
                        clickAction: "FLUTTER_NOTIFICATION_CLICK",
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
                        actions: [{ action: "open", title: "✅ Open App" }],
                    },
                },
            };

            // Nobody received it: free the reminder for the next run
            const release = () => logDoc.ref.update({ notified_at: null }).catch(() => undefined);
            let response: admin.messaging.BatchResponse;
            try {
                response = await messaging.sendEachForMulticast(message);
            } catch (err) {
                logger.error("[sendMedicationReminders] Send error:", err);
                await release();
                continue;
            }
            if (response.successCount === 0) await release();
            totalSent += response.successCount;
            totalFailed += response.failureCount;

            // ── 4. Clean up stale/invalid tokens ────────────────────────────
            if (response.failureCount > 0) {
                const staleTokenDeletions: Promise<void>[] = [];

                response.responses.forEach((resp, idx) => {
                    if (!resp.success) {
                        const errCode = resp.error?.code;
                        // These codes mean the token is permanently invalid
                        if (
                            errCode === "messaging/registration-token-not-registered" ||
                            errCode === "messaging/invalid-registration-token"
                        ) {
                            logger.warn(
                                `[sendMedicationReminders] Removing stale token: ${tokens[idx]}`
                            );
                            staleTokenDeletions.push(
                                db
                                    .collection("fcm_tokens")
                                    .doc(tokens[idx])
                                    .delete()
                                    .then(() => undefined)
                            );
                        } else {
                            logger.warn(
                                `[sendMedicationReminders] Send failure (${errCode}) for token index ${idx}`
                            );
                        }
                    }
                });

                await Promise.all(staleTokenDeletions);
            }
        }

        logger.info(
            `[sendMedicationReminders] Done. Sent: ${totalSent}, Failed: ${totalFailed}`
        );
    }
);
