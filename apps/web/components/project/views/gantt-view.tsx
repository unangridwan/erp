"use client";

import { addIsoDays, daysBetween, ganttRange, groupTasks, taskSpan } from "@erp/shared";
import { useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { useI18n } from "../../../lib/i18n";
import { todayIso } from "../common";
import { Avatars } from "./cells";
import { groupLabel } from "./labels";
import type { ViewProps } from "./list-view";
import type { BoardTask } from "./types";
import { textOn } from "../../../lib/contrast";

const ROW = 34;
type Drag = { id: string; mode: "move" | "start" | "end"; x: number; delta: number };

/**
 * Timeline/Gantt: bar mulai→tenggat yang bisa digeser dan diubah ukurannya, garis dependensi, garis hari ini, skala
 * hari/minggu/bulan. Klik baris tugas tanpa tanggal untuk menjadwalkannya di hari itu.
 */
export function GanttView({ board, tasks, config, onOpen, update }: ViewProps) {
  const { l, locale } = useI18n();
  const today = todayIso();
  const [scale, setScale] = useState(config.ganttScale);
  const [drag, setDrag] = useState<Drag | null>(null);
  const dragRef = useRef<Drag | null>(null);
  const range = ganttRange(tasks, scale, today);
  const dw = range.dayWidth;
  const width = range.days * dw;
  const groups = groupTasks(
    tasks,
    config.groupBy,
    { today, me: board.me },
    config.groupBy === "stage" ? board.stages.map((s) => s.id) : [],
  );
  type Row = { kind: "group"; key: string } | { kind: "task"; task: BoardTask };
  const rows: Row[] = groups.flatMap((g) => [
    ...(config.groupBy !== "none" ? [{ kind: "group" as const, key: g.key }] : []),
    ...g.tasks.map((task) => ({ kind: "task" as const, task })),
  ]);
  const rowOf = new Map<string, number>();
  rows.forEach((r, i) => r.kind === "task" && !rowOf.has(r.task.id) && rowOf.set(r.task.id, i));

  const fmt = (iso: string, o: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat(locale === "id" ? "id-ID" : "en-GB", { timeZone: "UTC", ...o }).format(
      new Date(`${iso}T00:00:00Z`),
    );
  const x = (iso: string) => daysBetween(range.from, iso) * dw;

  /** Rentang tugas setelah memperhitungkan seretan yang sedang berlangsung. */
  const spanOf = (t: BoardTask) => {
    const s = taskSpan(t);
    if (!s) return null;
    if (!drag || drag.id !== t.id || !drag.delta) return s;
    const from = drag.mode === "end" ? s.from : addIsoDays(s.from, drag.delta);
    const to = drag.mode === "start" ? s.to : addIsoDays(s.to, drag.delta);
    return from <= to ? { from, to } : s;
  };

  function begin(e: ReactPointerEvent, t: BoardTask, mode: Drag["mode"]) {
    if (!board.canEdit) return;
    e.preventDefault();
    e.stopPropagation();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    const d = { id: t.id, mode, x: e.clientX, delta: 0 };
    dragRef.current = d;
    setDrag(d);
  }
  function moveDrag(e: ReactPointerEvent) {
    const d = dragRef.current;
    if (!d) return;
    const delta = Math.round((e.clientX - d.x) / dw);
    if (delta !== d.delta) {
      dragRef.current = { ...d, delta };
      setDrag(dragRef.current);
    }
  }
  function end(t: BoardTask) {
    const d = dragRef.current;
    dragRef.current = null;
    setDrag(null);
    if (!d) return;
    if (!d.delta) {
      if (d.mode === "move") onOpen(t.id);
      return;
    }
    const s = taskSpan(t)!;
    const from = d.mode === "end" ? s.from : addIsoDays(s.from, d.delta);
    const to = d.mode === "start" ? s.to : addIsoDays(s.to, d.delta);
    if (from > to) return;
    void update(t.id, { dateStart: from, dateDeadline: to });
  }

  // Header: bulan di atas, lalu hari (skala hari/minggu) atau minggu (skala bulan).
  const months: { start: string; days: number }[] = [];
  for (let i = 0; i < range.days; i++) {
    const d = addIsoDays(range.from, i);
    const last = months[months.length - 1];
    if (last && last.start.slice(0, 7) === d.slice(0, 7)) last.days++;
    else months.push({ start: d, days: 1 });
  }
  const ticks: { at: string; label: string }[] = [];
  for (let i = 0; i < range.days; i++) {
    const d = addIsoDays(range.from, i);
    const dow = new Date(`${d}T00:00:00Z`).getUTCDay();
    if (scale === "day") ticks.push({ at: d, label: String(Number(d.slice(8))) });
    else if (dow === 1)
      ticks.push({
        at: d,
        label: scale === "week" ? String(Number(d.slice(8))) : fmt(d, { day: "numeric" }),
      });
  }

  // Garis dependensi: dari ujung bar yang ditunggu ke awal bar yang menunggu.
  const arrows: { d: string; key: string; late: boolean }[] = [];
  for (const t of tasks) {
    const ts = spanOf(t);
    const tr = rowOf.get(t.id);
    if (!ts || tr == null) continue;
    for (const depId of t.blockedBy) {
      const dep = tasks.find((x) => x.id === depId);
      const ds = dep && spanOf(dep);
      const dr = dep && rowOf.get(dep.id);
      if (!dep || !ds || dr == null) continue;
      const x1 = x(ds.to) + dw;
      const y1 = dr * ROW + ROW / 2;
      const x2 = x(ts.from);
      const y2 = tr * ROW + ROW / 2;
      const mid = Math.max(x1 + 8, Math.min(x2 - 8, x1 + 8));
      arrows.push({
        key: `${dep.id}-${t.id}`,
        late: ds.to >= ts.from,
        d: `M${x1},${y1} H${mid} V${y2} H${x2 - 2}`,
      });
    }
  }

  return (
    <div className="gantt-view">
      <div className="toolbar gantt-toolbar">
        <span className="seg" role="group" aria-label={l("Skala", "Scale")}>
          {(["day", "week", "month"] as const).map((s) => (
            <button key={s} type="button" className={scale === s ? "active" : ""} onClick={() => setScale(s)}>
              {s === "day" ? l("Hari", "Day") : s === "week" ? l("Minggu", "Week") : l("Bulan", "Month")}
            </button>
          ))}
        </span>
        <small className="muted">
          {l(
            "Seret bar untuk menggeser, ujung bar untuk mengubah durasi; klik baris kosong untuk menjadwalkan.",
            "Drag a bar to move it, its edges to resize; click an empty row to schedule.",
          )}
        </small>
      </div>
      <div className="gantt" style={{ ["--row" as string]: `${ROW}px` }}>
        <div className="gantt-left">
          <div className="gantt-head-left">{l("Tugas", "Task")}</div>
          {rows.map((r, i) =>
            r.kind === "group" ? (
              <div key={`g${r.key}${i}`} className="gantt-row group">
                {groupLabel(config.groupBy, r.key, board, l).text}
              </div>
            ) : (
              <div key={r.task.id + i} className={`gantt-row${r.task.done ? " done" : ""}`}>
                <button
                  type="button"
                  className="link task-open"
                  onClick={() => onOpen(r.task.id)}
                  title={r.task.name}
                >
                  {r.task.name}
                </button>
                <Avatars ids={r.task.assigneeIds} people={board.people} max={2} />
              </div>
            ),
          )}
        </div>
        <div className="gantt-right">
          <div className="gantt-scroll" style={{ width }}>
            <div className="gantt-head">
              <div className="gantt-months">
                {months.map((m) => (
                  <span key={m.start} style={{ width: m.days * dw }}>
                    {m.days * dw > 60 ? fmt(m.start, { month: "short", year: "numeric" }) : ""}
                  </span>
                ))}
              </div>
              <div className="gantt-ticks">
                {ticks.map((t) => (
                  <span key={t.at} style={{ left: x(t.at) }}>
                    {t.label}
                  </span>
                ))}
              </div>
            </div>
            <div className="gantt-body" style={{ height: rows.length * ROW }}>
              {ticks.map((t) => (
                <span key={`l${t.at}`} className="gantt-grid" style={{ left: x(t.at) }} />
              ))}
              {today >= range.from && today <= range.to && (
                <span
                  className="gantt-today"
                  style={{ left: x(today) + dw / 2 }}
                  title={l("Hari ini", "Today")}
                />
              )}
              <svg className="gantt-arrows" width={width} height={rows.length * ROW} aria-hidden>
                <defs>
                  <marker
                    id="gantt-arrow"
                    viewBox="0 0 8 8"
                    refX="7"
                    refY="4"
                    markerWidth="6"
                    markerHeight="6"
                    orient="auto"
                  >
                    <path d="M0,0 L8,4 L0,8 z" fill="currentColor" />
                  </marker>
                </defs>
                {arrows.map((a) => (
                  <path key={a.key} d={a.d} className={a.late ? "late" : ""} markerEnd="url(#gantt-arrow)" />
                ))}
              </svg>
              {rows.map((r, i) => {
                if (r.kind === "group")
                  return <div key={`gb${i}`} className="gantt-lane group" style={{ top: i * ROW }} />;
                const t = r.task;
                const s = spanOf(t);
                const stage = board.stages.find((st) => st.id === t.stageId);
                return (
                  <div
                    key={`b${t.id}${i}`}
                    className="gantt-lane"
                    style={{ top: i * ROW }}
                    onClick={(e) => {
                      if (s || !board.canEdit) return;
                      const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
                      const day = addIsoDays(range.from, Math.floor((e.clientX - rect.left) / dw));
                      void update(t.id, { dateStart: day, dateDeadline: day });
                    }}
                    title={s ? undefined : l("Klik untuk menjadwalkan", "Click to schedule")}
                  >
                    {s && (
                      <div
                        role="button"
                        tabIndex={0}
                        aria-label={`${t.name}: ${s.from} – ${s.to}`}
                        className={`gantt-bar${t.done ? " done" : ""}${t.blocked ? " blocked" : ""}${drag?.id === t.id ? " dragging" : ""}`}
                        style={{
                          left: x(s.from),
                          width: (daysBetween(s.from, s.to) + 1) * dw,
                          background: stage?.color,
                          color: textOn(stage?.color),
                        }}
                        onPointerDown={(e) => begin(e, t, "move")}
                        onPointerMove={moveDrag}
                        onPointerUp={() => end(t)}
                        onKeyDown={(e) => e.key === "Enter" && onOpen(t.id)}
                      >
                        {board.canEdit && (
                          <span
                            className="gantt-handle start"
                            onPointerDown={(e) => begin(e, t, "start")}
                            onPointerMove={moveDrag}
                            onPointerUp={() => end(t)}
                          />
                        )}
                        <span className="gantt-label">{t.name}</span>
                        {board.canEdit && (
                          <span
                            className="gantt-handle end"
                            onPointerDown={(e) => begin(e, t, "end")}
                            onPointerMove={moveDrag}
                            onPointerUp={() => end(t)}
                          />
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
