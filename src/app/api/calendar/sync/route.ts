import { NextResponse } from "next/server";
import { getAdminDb } from "@/lib/firebase/admin";
import { handle, patientNameFor, requireId, requireMedication } from "@/lib/server/auth";
import { google } from "googleapis";
import { addDays } from "date-fns";

const oauth2Client = new google.auth.OAuth2(
    process.env.GOOGLE_CLIENT_ID,
    process.env.GOOGLE_CLIENT_SECRET,
    process.env.GOOGLE_REDIRECT_URI
);

/**
 * POST /api/calendar/sync
 * Creates Google Calendar events for a medication schedule.
 * Requires the caregiver to have already authorized Google OAuth.
 */
export const POST = handle(async (req) => {
    const medication_id = requireId((await req.json().catch(() => ({}))).medication_id, "medication_id");
    const db = getAdminDb();
    const medDoc = await requireMedication(req, db, medication_id);
    const med = { id: medDoc.id, ...medDoc.data() } as {
        id: string;
        name: string;
        dosage: string;
        notes?: string;
        times: string[];
        start_date: string;
        end_date?: string;
        frequency: string;
        patient_id: string;
        group_id: string;
    };

    const patientName = await patientNameFor(db, med);

    // Only caregivers of this medication's group, never everyone's calendars
    const group = (await db.collection("care_groups").doc(med.group_id).get()).data();
    const refs = ((group?.members ?? []) as string[]).map((uid) => db.collection("caregivers").doc(uid));
    const caregivers = (refs.length ? await db.getAll(...refs) : []).filter((d) => d.data()?.google_refresh_token);

    if (caregivers.length === 0) {
        return NextResponse.json({ ok: false, message: "No caregivers with Google auth found" });
    }

    const results: { caregiver: string; eventIds: string[] }[] = [];

    for (const cgDoc of caregivers) {
        const caregiver = { id: cgDoc.id, ...cgDoc.data() } as unknown as {
            id: string;
            name: string;
            google_refresh_token: string;
        };

        try {
            oauth2Client.setCredentials({ refresh_token: caregiver.google_refresh_token });
            const calendar = google.calendar({ version: "v3", auth: oauth2Client });

            const eventIds: string[] = [];
            const startDate = new Date(med.start_date);
            const endDate = med.end_date ? new Date(med.end_date) : addDays(startDate, 30);

            for (const time of med.times) {
                const [hours, minutes] = time.split(":").map(Number);
                let current = new Date(startDate);

                while (current <= endDate) {
                    const start = new Date(current);
                    start.setHours(hours, minutes, 0, 0);
                    const end = new Date(start);
                    end.setMinutes(end.getMinutes() + 15);

                    const event = await calendar.events.insert({
                        calendarId: "primary",
                        requestBody: {
                            summary: `💊 ${med.name} – ${med.dosage}`,
                            description: `Patient: ${patientName}\nDosage: ${med.dosage}\nNotes: ${med.notes ?? "—"}\n\nManaged by BuckMed`,
                            start: { dateTime: start.toISOString() },
                            end: { dateTime: end.toISOString() },
                            reminders: {
                                useDefault: false,
                                overrides: [{ method: "popup", minutes: 10 }],
                            },
                            colorId: "3", // Sage green
                        },
                    });

                    if (event.data.id) eventIds.push(event.data.id);

                    // Advance by frequency
                    current = addDays(current, med.frequency === "weekly" ? 7 : 1);
                }
            }

            results.push({ caregiver: caregiver.name, eventIds });
        } catch (err: any) {
            console.error(`[Calendar] Error for caregiver ${caregiver.name}:`, err.message);
        }
    }

    return NextResponse.json({ ok: true, results });
});
