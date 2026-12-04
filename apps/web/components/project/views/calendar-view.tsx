"use client";

import { addIsoDays, daysBetween, shiftDates, taskSpan } from "@erp/shared";
import { useState } from "react";
import { useI18n } from "../../../lib/i18n";
import { mondayOf, todayIso } from "../common";
import { StatusDot } from "./cells";
import type { ViewProps } from "./list-view";
import type { BoardTask } from "./types";

const MAX_PER_DAY = 4;

/**
 * Kalender bulan/minggu menurut rentang mulai–tenggat. Seret tugas ke hari lain menggeser tanggalnya (durasi tetap);
 * seret tugas tanpa tanggal dari panel samping untuk memberi tenggat.
 */
export function CalendarView({ board, tasks, config, onOpen, update }: ViewProps) {
  const { l, locale } = useI18n();
  const today = todayIso();
  const [mode, setMode] = useState<"month" | "week">(config.calendarMode);
  const [anchor, setAnchor] = useState(today);
  const [drop, setDrop] = useState<string | null>(null);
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
    if (!t) return;
    const span = taskSpan(t);
    if (!span) void update(id, { dateDeadline: day });
    else {
      // Geser menurut hari yang diseret: tanggal acuan = tenggat (atau mulai bila tanpa tenggat).
      const ref = t.dateDeadline ?? t.dateStart!;
      const diff = daysBetween(ref, day);
      if (diff) void update(id, shiftDates(t, diff));
    }
  }

  const chip = (t: BoardTask, d: string) => {
    const span = taskSpan(t)!;
    const first = span.from === d || d === start || new Date(`${d}T00:00:00Z`).getUTCDay() === 1;
    const stage = board.stages.find((s) => s.id === t.stageId);
    return (
      <button
        key={t.id}
        type="button"
        draggable={board.canEdit}
        onDragStart={(e) => e.dataTransfer.setData("text/plain", t.id)}
        className={`cal-chip${t.done ? " done" : ""}${!t.done && t.dateDeadline && t.dateDeadline < today ? " late" : ""}${span.from !== span.to ? " span" : ""}${first ? "" : " cont"}`}
        style={{ borderLeftColor: stage?.color }}
        title={t.name}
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
                  if (!board.canEdit) return;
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
                <span className="cal-num">{Number(d.slice(8))}</span>
                {list.slice(0, mode === "week" ? 50 : MAX_PER_DAY).map((t) => chip(t, d))}
                {mode === "month" && list.length > MAX_PER_DAY && (
                  <small className="muted">+{list.length - MAX_PER_DAY}</small>
                )}
              </div>
            );
          })}
        </div>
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
            draggable={board.canEdit}
            onDragStart={(e) => e.dataTransfer.setData("text/plain", t.id)}
            onClick={() => onOpen(t.id)}
          >
            <StatusDot stage={board.stages.find((s) => s.id === t.stageId)} /> {t.name}
          </button>
        ))}
        {board.canEdit && undated.length > 0 && (
          <p className="muted small">
            {l("Seret ke tanggal untuk memberi tenggat.", "Drag onto a day to set a due date.")}
          </p>
        )}
      </aside>
    </div>
  );
}
