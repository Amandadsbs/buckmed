"use client";

import { Clock } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { nextDoses } from "@/lib/intervalDoses";

// Preset interval suggestions
const INTERVAL_PRESETS = [
    { label: "A cada 12h", hours: 12 },
    { label: "A cada 24h", hours: 24 },
    { label: "A cada 48h", hours: 48 },
    { label: "A cada 72h", hours: 72 },
    { label: "A cada 96h", hours: 96 },
];

export function toLocalDatetimeValue(date: Date): string {
    // Returns "YYYY-MM-DDTHH:MM" for datetime-local inputs
    const pad = (n: number) => String(n).padStart(2, "0");
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

interface IntervalFieldsProps {
    hours: number;
    firstDoseAt: string;   // value of a datetime-local input
    onChange: (key: "interval_hours" | "first_dose_at", value: number | string) => void;
}

/** Interval and first dose, used when adding and when editing a medication. */
export function IntervalFields({ hours, firstDoseAt, onChange }: IntervalFieldsProps) {
    return (
        <div className="bg-indigo-50 border border-indigo-100 rounded-2xl p-4 flex flex-col gap-4 animate-fade-in">
            <div className="flex items-center gap-2 mb-1">
                <Clock size={16} className="text-indigo-500" />
                <p className="font-bold text-indigo-700 text-sm m-0">Configurar Intervalo</p>
            </div>

            {/* Presets */}
            <div className="flex flex-wrap gap-2">
                {INTERVAL_PRESETS.map((p) => (
                    <button
                        key={p.hours}
                        type="button"
                        onClick={() => onChange("interval_hours", p.hours)}
                        className={`px-3 py-1.5 rounded-full text-xs font-bold border transition-all ${hours === p.hours
                                ? "bg-indigo-600 text-white border-indigo-600"
                                : "bg-white text-indigo-600 border-indigo-200 hover:border-indigo-400"
                            }`}
                    >
                        {p.label}
                    </button>
                ))}
            </div>

            {/* Custom hours */}
            <div className="flex flex-col gap-1.5">
                <Label className="text-xs font-semibold text-indigo-700">Ou insira um intervalo personalizado (horas)</Label>
                <div className="flex items-center gap-2">
                    <Input
                        type="number" min={1} max={720}
                        value={hours}
                        onChange={(e) => onChange("interval_hours", parseInt(e.target.value) || 0)}
                        className="h-11 w-28 rounded-xl border-indigo-200 bg-white px-3 text-base shadow-sm text-center font-bold text-indigo-800"
                    />
                    <span className="text-sm font-semibold text-indigo-600">horas entre doses</span>
                </div>
            </div>

            {/* First dose datetime */}
            <div className="flex flex-col gap-1.5">
                <Label htmlFor="first-dose-at" className="text-xs font-semibold text-indigo-700">
                    Data e horário da 1ª dose *
                </Label>
                <Input
                    id="first-dose-at"
                    type="datetime-local"
                    value={firstDoseAt}
                    onChange={(e) => onChange("first_dose_at", e.target.value)}
                    className="h-11 rounded-xl border-indigo-200 bg-white px-3 text-base shadow-sm text-slate-800"
                />
            </div>

            {/* Preview next doses */}
            {firstDoseAt && hours > 0 && (
                <div className="bg-white border border-indigo-100 rounded-xl p-3">
                    <p className="text-xs font-bold text-indigo-700 mb-2 m-0">Próximas doses (prévia):</p>
                    <div className="space-y-1">
                        {nextDoses(firstDoseAt, hours, 3).map((d, i) => {
                            return (
                                <p key={i} className="text-xs text-slate-600 flex items-center gap-2 m-0">
                                    <span className="w-4 h-4 bg-indigo-100 text-indigo-600 rounded-full text-[10px] font-bold flex items-center justify-center shrink-0">{i + 1}</span>
                                    {d.toLocaleString("pt-BR", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })}
                                </p>
                            );
                        })}
                    </div>
                </div>
            )}
        </div>
    );
}
