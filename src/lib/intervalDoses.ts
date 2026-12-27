/**
 * Rules for interval medications (every 48h, 72h…), shared by the screens and
 * by the API that creates the doses. No Firebase imports here.
 */

const HOUR_MS = 3_600_000;

/** Doses are shown and notified in the family's local time; the server runs in UTC. */
const TIME_ZONE = "America/Sao_Paulo";

const dateFormat = new Intl.DateTimeFormat("sv-SE", { timeZone: TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit" });
const timeFormat = new Intl.DateTimeFormat("sv-SE", { timeZone: TIME_ZONE, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

/** "yyyy-MM-dd" in local time */
export const localDate = (d: Date) => dateFormat.format(d);
/** "HH:mm" in local time */
export const localTime = (d: Date) => timeFormat.format(d);

/** The first `count` doses due at or after `from`, counting from the first dose. */
export function nextDoses(firstDoseAt: string | Date, intervalHours: number, count: number, from = new Date()): Date[] {
    const first = new Date(firstDoseAt).getTime();
    const step = intervalHours * HOUR_MS;
    if (Number.isNaN(first) || !(intervalHours >= 1)) return [];
    const skipped = Math.max(0, Math.ceil((from.getTime() - first) / step));
    return Array.from({ length: count }, (_, i) => new Date(first + (skipped + i) * step));
}

/** Every dose from today up to `lastDate` ("yyyy-MM-dd", inclusive), in local dates. */
export function dosesFromToday(firstDoseAt: string, intervalHours: number, lastDate: string, now = new Date()): Date[] {
    const today = localDate(now);
    // Start up to a day back so that doses from earlier today are included
    const from = new Date(now.getTime() - 24 * HOUR_MS);
    const doses: Date[] = [];
    let [dose] = nextDoses(firstDoseAt, intervalHours, 1, from);
    while (dose && localDate(dose) <= lastDate) {
        if (localDate(dose) >= today) doses.push(dose);
        dose = new Date(dose.getTime() + intervalHours * HOUR_MS);
    }
    return doses;
}
