/** Tells which weekday a weekly medication falls on: the same as its start date. */
export function WeeklyHint({ startDate }: { startDate: string }) {
    if (!startDate) return null;
    const weekday = new Date(`${startDate}T12:00:00`).toLocaleDateString("pt-BR", { weekday: "long" });
    return (
        <p className="text-xs text-slate-500 m-0 -mt-2">
            Uma dose por semana. Dia: <strong className="text-slate-700">{weekday}</strong>, o mesmo da data de início.
        </p>
    );
}
