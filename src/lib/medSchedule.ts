/** Rules shared by the screens that add and edit a medication. */

const TIMES_PER_DAY: Record<string, number> = { daily: 1, twice_daily: 2, three_times_daily: 3 };
const FREQUENCY_BY_TIMES = ["daily", "twice_daily", "three_times_daily"];

interface ScheduleForm {
    frequency: string;
    times: string[];
    interval_hours: number;
    first_dose_at: string;   // value of a datetime-local input
    start_date: string;
    end_date?: string;
}

/** "08:00" + 12h = "20:00" */
function addHours(time: string, hours: number): string {
    const [h, m] = (time || "08:00").split(":");
    return `${String((Number(h) + hours) % 24).padStart(2, "0")}:${m}`;
}

/** Times that match the chosen frequency: "2× ao dia" always has two. */
export function timesForFrequency(frequency: string, times: string[]): string[] {
    const count = TIMES_PER_DAY[frequency];
    if (!count || times.length === count) return times;
    if (times.length > count) return times.slice(0, count);
    // Spread over the day, from the first time already filled in
    return Array.from({ length: count }, (_, i) => addHours(times[0], (24 / count) * i));
}

/** Frequency that matches the times after one is added or removed. */
export function frequencyForTimes(frequency: string, times: string[]): string {
    if (!(frequency in TIMES_PER_DAY)) return frequency;
    return FREQUENCY_BY_TIMES[times.length - 1] ?? "custom";
}

/** What must be fixed before saving, or "" when the schedule is complete. */
export function scheduleError(form: ScheduleForm): string {
    const isInterval = form.frequency === "interval";

    if (isInterval) {
        if (!(form.interval_hours >= 1)) return "Informe o intervalo em horas.";
        if (!form.first_dose_at) return "Informe a data e o horário da 1ª dose.";
    } else {
        if (form.times.length === 0 || form.times.some((t) => !t)) return "Preencha todos os horários.";
        if (new Set(form.times).size !== form.times.length) return "Há horários repetidos.";
        const count = TIMES_PER_DAY[form.frequency];
        if (count && form.times.length !== count) {
            return `A frequência escolhida pede ${count} ${count === 1 ? "horário" : "horários"}.`;
        }
        if (!form.start_date) return "Informe a data de início.";
    }

    const firstDay = isInterval ? form.first_dose_at.slice(0, 10) : form.start_date;
    if (form.end_date && form.end_date < firstDay) return "A data de fim não pode ser antes do início.";
    return "";
}
