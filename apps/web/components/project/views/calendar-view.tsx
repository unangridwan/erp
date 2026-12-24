"use client";

import { addIsoDays, daysBetween, shiftDates, taskSpan } from "@erp/shared";
import { useState } from "react";
import { useI18n } from "../../../lib/i18n";
import { mondayOf, todayIso } from "../common";
import { StatusDot } from "./cells";

const MAX_PER_DAY = 4;

export interface CalendarTask {
  id: string;
  name: string;
  dateStart: string | null;
  dateDeadline: string | null;
  done: boolean;
}
export type CalendarDates = Partial<Pick<CalendarTask, "dateStart" | "dateDeadline">>;

/**
 * Kalender bulan/minggu menurut rentang mulai–tenggat. Seret tugas ke hari lain menggeser tanggalnya (durasi tetap);
 * seret tugas tanpa tanggal dari panel samping untuk memberi tenggat. Klik angka tanggal (atau "+n") membuka daftar hari
 * itu; di sana tenggat bisa diubah tanpa menyeret (sentuh & keyboard). Dipakai tab proyek dan Tugas Saya.
 */
export function CalendarView<T extends CalendarTask>({
  tasks,
  defaultMode = "month",
  stageOf,
  hintOf,
  canEdit,
  onOpen,
  update,
}: {
  tasks: T[];
  defaultMode?: "month" | "week";
  stageOf: (t: T) => { name: string; color: string } | null | undefined;
  /** Keterangan tambahan (mis. kode proyek) di judul bantu & daftar hari. */
  hintOf?: (t: T) => string;
  canEdit: (t: T) => boolean;
  onOpen: (id: string) => void;
  update: (id: string, dates: CalendarDates) => unknown;
}) {
  const { l, locale } = useI18n();
  const today = todayIso();
  const [mode, setMode] = useState<"month" | "week">(defaultMode);
  const [anchor, setAnchor] = useState(today);
  const [drop, setDrop] = useState<string | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const monthStart = `${anchor.slice(0, 8)}01`;
  const start = mode === "month" ? mondayOf(monthStart) : mondayOf(anchor);
  const weeks = mode === "month" ? 6 : 1;
  const days = Array.from({ length: weeks * 7 }, (_, i) => addIsoDays(start, i));
  const end = days[days.length - 1]!;
  const dated = tasks.filter((t) => taskSpan(t));
  const undated = tasks.filter((t) => !taskSpan(t));
  const onDay = (d: string) =>
    dated.filter((t) => {
      const s = taskSpan(t)!;
      return s.from <= d && s.to >= d;
    });
  const fmt = (iso: string, o: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat(locale === "id" ? "id-ID" : "en-GB", { timeZone: "UTC", ...o }).format(
      new Date(`${iso}T00:00:00Z`),
    );
  const move = (d: string) => {
    if (mode === "month") {
      const dt = new Date(`${monthStart}T00:00:00Z`);
      dt.setUTCMonth(dt.getUTCMonth() + (d === "next" ? 1 : -1));
      setAnchor(dt.toISOString().slice(0, 10));
    } else setAnchor(addIsoDays(anchor, d === "next" ? 7 : -7));
  };

  function dropOn(day: string, id: string) {
    const t = tasks.find((x) => x.id === id);
    if (!t || !canEdit(t)) return;
    const span = taskSpan(t);
    if (!span) void update(id, { dateDeadline: day });
    else {
      // Geser menurut hari yang diseret: tanggal acuan = tenggat (atau mulai bila tanpa tenggat).
      const ref = t.dateDeadline ?? t.dateStart!;
      const diff = daysBetween(ref, day);
      if (diff) void update(id, shiftDates(t, diff));
    }
  }

  const anyEditable = tasks.some(canEdit);
  const label = (t: T) => [t.name, hintOf?.(t)].filter(Boolean).join(" · ");

  const chip = (t: T, d: string) => {
    const span = taskSpan(t)!;
    const first = span.from === d || d === start || new Date(`${d}T00:00:00Z`).getUTCDay() === 1;
    return (
      <button
        key={t.id}
        type="button"
        draggable={canEdit(t)}
        onDragStart={(e) => e.dataTransfer.setData("text/plain", t.id)}
        className={`cal-chip${t.done ? " done" : ""}${!t.done && t.dateDeadline && t.dateDeadline < today ? " late" : ""}${span.from !== span.to ? " span" : ""}${first ? "" : " cont"}`}
        style={{ borderLeftColor: stageOf(t)?.color }}
        title={label(t)}
        onClick={() => onOpen(t.id)}
      >
        {first ? t.name : " "}
      </button>
    );
  };

  return (
    <div className="calendar-view">
      <div className="cal-main">
        <div className="toolbar cal-toolbar">
          <button type="button" onClick={() => move("prev")} aria-label={l("Sebelumnya", "Previous")}>
            ‹
          </button>
          <button type="button" onClick={() => setAnchor(today)}>
            {l("Hari ini", "Today")}
          </button>
          <button type="button" onClick={() => move("next")} aria-label={l("Berikutnya", "Next")}>
            ›
          </button>
          <strong className="cal-title">
            {mode === "month"
              ? fmt(monthStart, { month: "long", year: "numeric" })
              : `${fmt(start, { day: "numeric", month: "short" })} – ${fmt(end, { day: "numeric", month: "short", year: "numeric" })}`}
          </strong>
          <span className="seg">
            <button
              type="button"
              className={mode === "month" ? "active" : ""}
              onClick={() => setMode("month")}
            >
              {l("Bulan", "Month")}
            </button>
            <button type="button" className={mode === "week" ? "active" : ""} onClick={() => setMode("week")}>
              {l("Minggu", "Week")}
            </button>
          </span>
        </div>
        <div className={`cal-grid ${mode}`} role="grid" aria-label={l("Kalender tugas", "Task calendar")}>
          {days.slice(0, 7).map((d) => (
            <div key={`h${d}`} className="cal-head" role="columnheader">
              {fmt(d, { weekday: "short" })}
            </div>
          ))}
          {days.map((d) => {
            const list = onDay(d);
            const outside = mode === "month" && d.slice(0, 7) !== monthStart.slice(0, 7);
            return (
              <div
                key={d}
                role="gridcell"
                aria-label={fmt(d, { day: "numeric", month: "long" })}
                className={`cal-day${outside ? " outside" : ""}${d === today ? " today" : ""}${drop === d ? " drop" : ""}`}
                onDragOver={(e) => {
                  if (!anyEditable) return;
                  e.preventDefault();
                  setDrop(d);
                }}
                onDragLeave={() => setDrop(null)}
                onDrop={(e) => {
                  e.preventDefault();
                  setDrop(null);
                  const id = e.dataTransfer.getData("text/plain");
                  if (id) dropOn(d, id);
                }}
              >
                <button
                  type="button"
                  className="cal-num"
                  aria-pressed={picked === d}
                  aria-label={`${fmt(d, { day: "numeric", month: "long" })}: ${l(`${list.length} tugas`, `${list.length} tasks`)}`}
                  onClick={() => setPicked(picked === d ? null : d)}
                >
                  {Number(d.slice(8))}
                </button>
                {list.slice(0, mode === "week" ? 50 : MAX_PER_DAY).map((t) => chip(t, d))}
                {mode === "month" && list.length > MAX_PER_DAY && (
                  <button
                    type="button"
                    className="link small cal-more"
                    aria-label={l(
                      `${list.length - MAX_PER_DAY} tugas lagi, ${fmt(d, { day: "numeric", month: "long" })}`,
                      `${list.length - MAX_PER_DAY} more tasks, ${fmt(d, { day: "numeric", month: "long" })}`,
                    )}
                    onClick={() => setPicked(d)}
                  >
                    +{list.length - MAX_PER_DAY}
                  </button>
                )}
              </div>
            );
          })}
        </div>
        {picked && (
          <section className="cal-picked" aria-live="polite">
            <h3>{fmt(picked, { weekday: "long", day: "numeric", month: "long" })}</h3>
            {onDay(picked).length === 0 && <p className="muted">{l("Tidak ada tugas.", "No tasks.")}</p>}
            <ul>
              {onDay(picked).map((t) => (
                <li key={t.id} className={t.done ? "done" : ""}>
                  <span>
                    <StatusDot stage={stageOf(t) ?? undefined} />{" "}
                    <button type="button" className="link" onClick={() => onOpen(t.id)}>
                      {t.name}
                    </button>
                    {hintOf && <small className="muted"> · {hintOf(t)}</small>}
                  </span>
                  {canEdit(t) && (
                    <input
                      type="date"
                      aria-label={l(`Tenggat ${t.name}`, `Due date of ${t.name}`)}
                      min={t.dateStart ?? undefined}
                      defaultValue={t.dateDeadline ?? ""}
                      key={t.dateDeadline}
                      onBlur={(e) => {
                        const v = e.target.value;
                        if (v && v !== t.dateDeadline) void update(t.id, { dateDeadline: v });
                      }}
                      onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
                    />
                  )}
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
      <aside className="cal-side" aria-label={l("Tanpa tanggal", "Unscheduled")}>
        <h3>
          {l("Tanpa tanggal", "Unscheduled")} <small className="muted">{undated.length}</small>
        </h3>
        {undated.length === 0 && (
          <p className="muted">{l("Semua tugas sudah bertanggal.", "Every task is scheduled.")}</p>
        )}
        {undated.slice(0, 100).map((t) => (
          <button
            key={t.id}
            type="button"
            className="cal-chip"
            draggable={canEdit(t)}
            onDragStart={(e) => e.dataTransfer.setData("text/plain", t.id)}
            title={label(t)}
            onClick={() => onOpen(t.id)}
          >
            <StatusDot stage={stageOf(t) ?? undefined} /> {t.name}
          </button>
        ))}
        {undated.some(canEdit) && undated.length > 0 && (
          <p className="muted small">
            {l("Seret ke tanggal untuk memberi tenggat.", "Drag onto a day to set a due date.")}
          </p>
        )}
      </aside>
    </div>
  );
}
