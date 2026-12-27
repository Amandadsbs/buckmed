"use client";

import { useState, useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { apiFetch } from "@/lib/apiFetch";
import { useAuth } from "@/components/providers/AuthProvider";
import { collection, doc, getDocs, setDoc, query, orderBy, serverTimestamp, where } from "firebase/firestore";
import { db } from "@/lib/firebase/client";
import { Patient } from "@/types";
import { ArrowLeft, Loader2, Plus, Trash2, Calendar } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Checkbox } from "@/components/ui/checkbox";
import { IntervalFields, toLocalDatetimeValue } from "@/components/meds/IntervalFields";
import { localDate } from "@/lib/intervalDoses";
import { frequencyForTimes, scheduleError, timesForFrequency } from "@/lib/medSchedule";
import { WeeklyHint } from "@/components/meds/WeeklyHint";

const FREQ_OPTIONS = [
    { value: "daily", label: "1× ao dia" },
    { value: "twice_daily", label: "2× ao dia" },
    { value: "three_times_daily", label: "3× ao dia" },
    { value: "weekly", label: "Semanal" },
    { value: "custom", label: "Personalizado" },
    { value: "interval", label: "Intervalo de Horas (48h, 72h…)" },
];

export default function NewMedPage() {
    const router = useRouter();
    const { profile } = useAuth();

    const [patients, setPatients] = useState<Patient[]>([]);
    const [form, setForm] = useState({
        patient_id: "",
        name: "",
        dosage: "",
        frequency: "daily",
        times: ["08:00"],
        // interval fields
        interval_hours: 48,
        first_dose_at: toLocalDatetimeValue(new Date()),
        // period
        start_date: localDate(new Date()),
        end_date: "",
        notes: "",
    });
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState("");
    const [syncCalendar, setSyncCalendar] = useState(false);
    // Same document on every attempt: saving again after a failure must not add a second medication
    const medId = useRef("");

    const isInterval = form.frequency === "interval";

    useEffect(() => {
        if (!profile?.active_group) return;
        const q = query(collection(db, "patients"), where("group_id", "==", profile.active_group), orderBy("name"));
        getDocs(q).then((snap) => {
            const list = snap.docs.map((d) => ({ id: d.id, ...d.data() } as Patient));
            setPatients(list);
            if (list[0]) setForm((f) => ({ ...f, patient_id: list[0].id }));
        });
    }, [profile?.active_group]);

    const field = (key: keyof typeof form, value: any) =>
        setForm((f) => ({ ...f, [key]: value }));

    const setFrequency = (frequency: string) => setForm((f) => ({ ...f, frequency, times: timesForFrequency(frequency, f.times) }));
    const setTimes = (times: string[]) => setForm((f) => ({ ...f, times, frequency: frequencyForTimes(f.frequency, times) }));
    const addTime = () => setTimes([...form.times, "12:00"]);
    const removeTime = (i: number) => setTimes(form.times.filter((_, idx) => idx !== i));
    const updateTime = (i: number, v: string) => setForm((f) => ({ ...f, times: f.times.map((t, idx) => (idx === i ? v : t)) }));

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!form.patient_id || !form.name.trim() || !form.dosage.trim()) {
            setError("Paciente, nome e dosagem são obrigatórios.");
            return;
        }
        if (!profile?.active_group) {
            setError("Nenhum grupo ativo.");
            return;
        }
        const invalid = scheduleError(form);
        if (invalid) {
            setError(invalid);
            return;
        }
        setLoading(true);
        setError("");

        try {
            medId.current ||= doc(collection(db, "medications")).id;
            await setDoc(doc(db, "medications", medId.current), {
                group_id: profile.active_group,
                patient_id: form.patient_id,
                name: form.name.trim(),
                dosage: form.dosage.trim(),
                frequency: form.frequency,
                // Daily-type fields
                times: isInterval ? [] : form.times,
                // Interval-type fields
                interval_hours: isInterval ? Number(form.interval_hours) : null,
                first_dose_at: isInterval ? new Date(form.first_dose_at).toISOString() : null,
                // Period
                start_date: form.start_date,
                end_date: form.end_date || null,
                notes: form.notes.trim() || null,
                created_at: serverTimestamp(),
            });

            // PUT also fixes the doses of an earlier attempt that stopped halfway
            const res = await apiFetch("/api/logs/generate", "PUT", { medication_id: medId.current }).catch(() => null);
            if (!res?.ok) {
                throw new Error("O medicamento foi salvo, mas as doses ainda não foram criadas. Toque em salvar de novo.");
            }

            if (syncCalendar) {
                await apiFetch("/api/calendar/sync", "POST", { medication_id: medId.current }).catch(() => null);
            }

            router.push("/meds");
        } catch (err: any) {
            setError(err.message ?? "Falha ao salvar");
            setLoading(false);
        }
    };

    return (
        <div className="max-w-md mx-auto px-4 py-6 pb-28 animate-fade-in min-h-dvh">

            {/* ── Header ── */}
            <div className="flex items-center gap-3 mb-8">
                <Link href="/meds" aria-label="Voltar para medicamentos" className="w-10 h-10 rounded-full bg-slate-100 hover:bg-slate-200 flex items-center justify-center text-slate-600 transition-colors">
                    <ArrowLeft size={20} />
                </Link>
                <div>
                    <p className="text-xs text-slate-500 uppercase tracking-widest font-bold mb-0.5">Novo</p>
                    <h1 className="text-[1.4rem] font-extrabold text-slate-800 leading-none">Adicionar Medicamento</h1>
                </div>
            </div>

            <form onSubmit={handleSubmit} noValidate className="flex flex-col gap-5">

                {/* ── Paciente ── */}
                <div className="flex flex-col gap-1.5">
                    <Label className="text-sm font-semibold text-slate-700">Paciente *</Label>
                    <Select onValueChange={(val) => field("patient_id", val)} value={form.patient_id || undefined}>
                        <SelectTrigger className="h-12 rounded-xl border-slate-200 bg-white px-4 text-base shadow-sm focus:ring-primary/20">
                            <SelectValue placeholder="Selecione um paciente" />
                        </SelectTrigger>
                        <SelectContent>
                            {patients.length === 0 && <SelectItem value="none" disabled>Nenhum paciente cadastrado</SelectItem>}
                            {patients.map((p) => <SelectItem key={p.id} value={p.id}>{p.name}</SelectItem>)}
                        </SelectContent>
                    </Select>
                </div>

                {/* ── Nome ── */}
                <div className="flex flex-col gap-1.5">
                    <Label htmlFor="med-name" className="text-sm font-semibold text-slate-700">Nome do Medicamento *</Label>
                    <Input
                        id="med-name" type="text" placeholder="ex: Amoxicilina"
                        value={form.name} onChange={(e) => field("name", e.target.value)} required
                        className="h-12 rounded-xl border-slate-200 bg-white px-4 text-base shadow-sm focus-visible:ring-primary/20 placeholder:text-slate-400"
                    />
                </div>

                {/* ── Dosagem ── */}
                <div className="flex flex-col gap-1.5">
                    <Label htmlFor="dosage" className="text-sm font-semibold text-slate-700">Dosagem *</Label>
                    <Input
                        id="dosage" type="text" placeholder="ex: 500mg"
                        value={form.dosage} onChange={(e) => field("dosage", e.target.value)} required
                        className="h-12 rounded-xl border-slate-200 bg-white px-4 text-base shadow-sm focus-visible:ring-primary/20 placeholder:text-slate-400"
                    />
                </div>

                {/* ── Frequência ── */}
                <div className="flex flex-col gap-1.5">
                    <Label className="text-sm font-semibold text-slate-700">Frequência</Label>
                    <Select onValueChange={setFrequency} value={form.frequency}>
                        <SelectTrigger className="h-12 rounded-xl border-slate-200 bg-white px-4 text-base shadow-sm focus:ring-primary/20">
                            <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                            {FREQ_OPTIONS.map((o) => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}
                        </SelectContent>
                    </Select>
                </div>

                {isInterval && (
                    <IntervalFields hours={form.interval_hours} firstDoseAt={form.first_dose_at} onChange={field} />
                )}

                {/* ── DAILY: time slots ── */}
                {!isInterval && (
                    <div className="flex flex-col gap-2">
                        <Label className="text-sm font-semibold text-slate-700">Horários *</Label>
                        <div className="flex flex-col gap-2">
                            {form.times.map((t, i) => (
                                <div key={i} className="flex gap-2 animate-fade-in">
                                    <Input
                                        type="time" value={t}
                                        onChange={(e) => updateTime(i, e.target.value)}
                                        className="h-12 flex-1 rounded-xl border-slate-200 bg-white px-4 text-base shadow-sm focus-visible:ring-primary/20 text-slate-800"
                                        aria-label={`Horário ${i + 1}`}
                                    />
                                    {form.times.length > 1 && (
                                        <button type="button" onClick={() => removeTime(i)}
                                            className="h-12 w-12 rounded-xl bg-rose-50 text-rose-500 border border-rose-100 flex items-center justify-center hover:bg-rose-100 transition-colors"
                                            aria-label="Remover horário">
                                            <Trash2 size={18} />
                                        </button>
                                    )}
                                </div>
                            ))}
                        </div>
                        <button type="button" onClick={addTime}
                            className="w-full h-11 rounded-xl bg-slate-50 border border-dashed border-slate-300 text-slate-500 flex items-center justify-center gap-2 font-semibold hover:bg-slate-100 transition-colors text-sm">
                            <Plus size={15} /> Adicionar Horário
                        </button>
                    </div>
                )}

                {/* ── Período ── */}
                <div className="grid grid-cols-2 gap-3">
                    <div className="flex flex-col gap-1.5">
                        <Label htmlFor="start-date" className="text-sm font-semibold text-slate-700">Data de Início</Label>
                        <Input id="start-date" type="date" value={form.start_date}
                            onChange={(e) => field("start_date", e.target.value)}
                            className="h-12 rounded-xl border-slate-200 bg-white px-4 text-base shadow-sm focus-visible:ring-primary/20 text-slate-800" />
                    </div>
                    <div className="flex flex-col gap-1.5">
                        <Label htmlFor="end-date" className="text-sm font-semibold text-slate-700">Data de Fim</Label>
                        <Input id="end-date" type="date" value={form.end_date}
                            onChange={(e) => field("end_date", e.target.value)}
                            className="h-12 rounded-xl border-slate-200 bg-white px-4 text-base shadow-sm focus-visible:ring-primary/20 text-slate-800" />
                    </div>
                </div>

                {form.frequency === "weekly" && <WeeklyHint startDate={form.start_date} />}

                {/* ── Observações ── */}
                <div className="flex flex-col gap-1.5">
                    <Label htmlFor="med-notes" className="text-sm font-semibold text-slate-700">Observações</Label>
                    <Textarea id="med-notes" placeholder="Instruções especiais, efeitos a observar..."
                        value={form.notes} onChange={(e) => field("notes", e.target.value)}
                        className="min-h-[110px] rounded-xl border-slate-200 bg-white px-4 py-3 text-base shadow-sm focus-visible:ring-primary/20 placeholder:text-slate-400 resize-none" />
                </div>

                {/* ── Google Agenda ── */}
                <div className="flex items-center gap-4 bg-slate-50 border border-slate-200 rounded-2xl p-4 cursor-pointer hover:bg-slate-100 transition-colors"
                    onClick={() => setSyncCalendar((v) => !v)}>
                    <Calendar size={20} className={syncCalendar ? "text-primary" : "text-slate-400"} />
                    <div className="flex-1">
                        <p className="font-bold text-[0.9rem] text-slate-800 m-0">Google Agenda</p>
                        <p className="text-xs text-slate-500 m-0 mt-0.5">Criar eventos para cada dose</p>
                    </div>
                    <Checkbox checked={syncCalendar}
                        className="w-6 h-6 rounded-md data-[state=checked]:bg-primary data-[state=checked]:border-primary" />
                </div>

                {/* ── Error ── */}
                {error && (
                    <div className="bg-rose-50 text-rose-600 text-sm font-semibold p-3 rounded-xl border border-rose-100">{error}</div>
                )}

                {/* ── CTA ── */}
                <button type="submit"
                    disabled={loading || !form.patient_id || !form.name.trim() || !form.dosage.trim()}
                    aria-label="Salvar medicamento"
                    className="w-full h-14 mt-2 bg-primary hover:bg-primary/90 disabled:opacity-50 disabled:cursor-not-allowed text-white text-base font-bold rounded-full transition-all shadow-[0_4px_16px_rgba(37,99,235,0.25)] flex items-center justify-center gap-2">
                    {loading
                        ? <><Loader2 size={18} className="animate-spin" /> Salvando...</>
                        : "Salvar Medicamento"}
                </button>
            </form>
        </div>
    );
}
