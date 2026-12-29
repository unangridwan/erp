"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { Modal, toast } from "../../../../components/feedback";
import { addDays, errorText } from "../../../../components/project/common";
import { useProjectTree } from "../../../../components/project/spaces-api";
import { api, latest } from "../../../../lib/api";
import { formatDate } from "../../../../lib/format";
import { useI18n } from "../../../../lib/i18n";
import { textOn } from "../../../../lib/contrast";

interface Task {
  id: string;
  name: string;
  projectId: string;
  projectCode: string;
  projectName: string;
  dateDeadline: string | null;
  estimate: number | null;
  remaining: number;
  overdue: boolean;
  assigneeIds: string[];
  weeksOf: Record<string, number[] | null>;
  canEdit: boolean;
}
interface PersonRow {
  employeeId: string;
  name: string;
  total: number;
  unscheduled: { tasks: number; hours: number };
  weeks: { hours: number; capacity: number; tasks: number; level: "none" | "ok" | "full" | "over" }[];
}
interface Workload {
  today: string;
  weeks: { from: string; to: string }[];
  people: PersonRow[];
  tasks: Task[];
  spaces: {
    id: string;
    name: string;
    icon: string | null;
    color: string;
    projects: number;
    open: number;
    overdue: number;
    doneWeek: number;
  }[];
}
/** Sel yang dibuka: orang + indeks minggu, "none" = belum dijadwalkan; person null = tanpa penanggung jawab. */
type Cell = { person: string | null; week: number | "none" | "all" };

/** Beban kerja: sisa jam tugas per orang × minggu dibanding kapasitas jadwal; tugas bisa dialihkan. */
export default function WorkloadPage() {
  const { l, locale } = useI18n();
  const tree = useProjectTree();
  const [spaceId, setSpaceId] = useState("");
  const [weeks, setWeeks] = useState(4);
  const [from, setFrom] = useState<string | null>(null);
  const [data, setData] = useState<Workload | null>(null);
  const [cell, setCell] = useState<Cell | null>(null);
  const [drag, setDrag] = useState<{ task: string; from: string | null } | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const q = new URLSearchParams({ weeks: String(weeks) });
    if (spaceId) q.set("spaceId", spaceId);
    if (from) q.set("from", from);
    try {
      setData(await latest("projects/workload", api<Workload>(`/projects/workload?${q}`)));
      setError(null);
    } catch (e) {
      setError(errorText(e));
    }
  }, [weeks, spaceId, from]);
  useEffect(() => {
    void load();
  }, [load]);

  const nf = (v: number) =>
    v.toLocaleString(locale === "id" ? "id-ID" : "en-US", { maximumFractionDigits: 1 });
  const nameOf = (id: string) => data?.people.find((p) => p.employeeId === id)?.name ?? "—";

  /** Alihkan tugas dari satu orang ke orang lain; penanggung jawab lain tetap. */
  const reassign = async (task: Task, fromId: string | null, toId: string) => {
    if (fromId === toId || (fromId === null && task.assigneeIds.includes(toId))) return;
    const rest = task.assigneeIds.filter((x) => x !== fromId && x !== toId);
    const at = fromId ? Math.min(task.assigneeIds.indexOf(fromId), rest.length) : rest.length;
    try {
      await api(`/project-tasks/${task.id}`, {
        method: "PATCH",
        body: { assigneeIds: [...rest.slice(0, at), toId, ...rest.slice(at)] },
      });
      toast.success(l(`${task.name} dialihkan ke ${nameOf(toId)}`, `${task.name} moved to ${nameOf(toId)}`));
      await load();
    } catch (e) {
      toast.error(errorText(e));
    }
  };

  const tasksOf = (c: Cell) =>
    (data?.tasks ?? []).filter((t) => {
      if (c.person === null) return t.assigneeIds.length === 0;
      if (!t.assigneeIds.includes(c.person)) return false;
      const w = t.weeksOf[c.person];
      return c.week === "all" || (c.week === "none" ? w === null : !!w?.includes(c.week));
    });
  const levelLabel = {
    none: l("kosong", "free"),
    ok: l("longgar", "available"),
    full: l("penuh", "full"),
    over: l("berlebih", "overloaded"),
  };
  const unassigned = data?.tasks.filter((t) => t.assigneeIds.length === 0) ?? [];
  /** "21–27 Des" atau "28 Des – 3 Jan". */
  const range = (w: { from: string; to: string }) => {
    const part = (d: string, o: Intl.DateTimeFormatOptions) =>
      new Date(`${d}T00:00:00Z`).toLocaleDateString(locale === "id" ? "id-ID" : "en-GB", {
        timeZone: "UTC",
        ...o,
      });
    const end = part(w.to, { day: "numeric", month: "short" });
    return w.from.slice(0, 7) === w.to.slice(0, 7)
      ? `${part(w.from, { day: "numeric" })}–${end}`
      : `${part(w.from, { day: "numeric", month: "short" })} – ${end}`;
  };

  return (
    <>
      <header className="toolbar">
        <h1>{l("Beban Kerja", "Workload")}</h1>
      </header>
      <section className="panel stack">
        <div className="inline-panel">
          <label className="field">
            <span>{l("Ruang", "Space")}</span>
            <select value={spaceId} onChange={(e) => setSpaceId(e.target.value)}>
              <option value="">{l("Semua ruang", "All spaces")}</option>
              {tree?.spaces.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>{l("Rentang", "Range")}</span>
            <select value={weeks} onChange={(e) => setWeeks(Number(e.target.value))}>
              {[2, 4, 8, 12].map((n) => (
                <option key={n} value={n}>
                  {l(`${n} minggu`, `${n} weeks`)}
                </option>
              ))}
            </select>
          </label>
          <div className="workload-nav">
            <button
              type="button"
              disabled={!data || !from}
              aria-label={l("Minggu sebelumnya", "Previous weeks")}
              onClick={() => {
                const prev = addDays(data!.weeks[0]!.from, -7);
                setFrom(prev <= data!.today && addDays(prev, 6) >= data!.today ? null : prev);
              }}
            >
              ‹
            </button>
            <button type="button" disabled={!from} onClick={() => setFrom(null)}>
              {l("Minggu ini", "This week")}
            </button>
            <button
              type="button"
              disabled={!data}
              aria-label={l("Minggu berikutnya", "Next weeks")}
              onClick={() => setFrom(addDays(data!.weeks[0]!.from, 7))}
            >
              ›
            </button>
          </div>
        </div>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        {!data && !error && <p className="muted">{l("Memuat…", "Loading…")}</p>}
        {data && data.spaces.length > 0 && (
          <ul className="space-cards">
            {data.spaces.map((s) => (
              <li key={s.id}>
                <Link href={`/projects/spaces/${s.id}`}>
                  <span
                    className="space-dot"
                    style={{ background: s.color, color: textOn(s.color) }}
                    aria-hidden
                  >
                    {s.icon ?? s.name[0]?.toUpperCase()}
                  </span>{" "}
                  <strong>{s.name}</strong>
                </Link>
                <small>
                  {l(`${s.open} terbuka`, `${s.open} open`)} ·{" "}
                  <span className={s.overdue ? "text-danger" : ""}>
                    {l(`${s.overdue} terlambat`, `${s.overdue} overdue`)}
                  </span>{" "}
                  · {l(`${s.doneWeek} selesai minggu ini`, `${s.doneWeek} done this week`)}
                </small>
              </li>
            ))}
          </ul>
        )}
        {data && data.people.length === 0 && (
          <p className="muted">
            {l(
              "Belum ada anggota proyek atau tugas yang ditugaskan.",
              "No project members or assigned tasks yet.",
            )}
          </p>
        )}
        {data && data.people.length > 0 && (
          <div className="table-scroll">
            <table className="workload" key={data.weeks.length}>
              <thead>
                <tr>
                  <th>{l("Orang", "Person")}</th>
                  {data.weeks.map((w) => (
                    <th key={w.from}>{range(w)}</th>
                  ))}
                  <th>{l("Belum dijadwalkan", "Unscheduled")}</th>
                </tr>
              </thead>
              <tbody>
                {data.people.map((p) => (
                  <tr
                    key={p.employeeId}
                    className={over === p.employeeId ? "drop" : ""}
                    onDragOver={(e) => {
                      if (!drag || drag.from === p.employeeId) return;
                      e.preventDefault();
                      setOver(p.employeeId);
                    }}
                    onDragLeave={() => setOver(null)}
                    onDrop={(e) => {
                      e.preventDefault();
                      setOver(null);
                      const t = data.tasks.find((x) => x.id === drag?.task);
                      if (t && drag) void reassign(t, drag.from, p.employeeId);
                      setDrag(null);
                    }}
                  >
                    <th scope="row">
                      <button
                        type="button"
                        className="link"
                        onClick={() => setCell({ person: p.employeeId, week: "all" })}
                      >
                        {p.name}
                      </button>
                      <small className="muted">{l(`${p.total} tugas`, `${p.total} tasks`)}</small>
                    </th>
                    {p.weeks.map((w, i) => (
                      <td key={i}>
                        <button
                          type="button"
                          className={`load-cell load-${w.level}`}
                          aria-label={`${p.name}, ${range(data.weeks[i]!)}: ${nf(w.hours)} / ${nf(w.capacity)} ${l("jam", "h")}, ${levelLabel[w.level]}`}
                          onClick={() => setCell({ person: p.employeeId, week: i })}
                        >
                          <span>
                            <strong>{nf(w.hours)}</strong> / {nf(w.capacity)} {l("jam", "h")}
                          </span>
                          <span className="load-bar" aria-hidden>
                            <span
                              style={{
                                width: `${w.capacity ? Math.min(100, (w.hours / w.capacity) * 100) : w.hours ? 100 : 0}%`,
                              }}
                            />
                          </span>
                          <small>
                            {w.tasks > 0 ? `${l(`${w.tasks} tugas`, `${w.tasks} tasks`)} · ` : ""}
                            {levelLabel[w.level]}
                          </small>
                        </button>
                      </td>
                    ))}
                    <td>
                      {p.unscheduled.tasks > 0 ? (
                        <button
                          type="button"
                          className="link"
                          onClick={() => setCell({ person: p.employeeId, week: "none" })}
                        >
                          {l(`${p.unscheduled.tasks} tugas`, `${p.unscheduled.tasks} tasks`)} ·{" "}
                          {nf(p.unscheduled.hours)} {l("jam", "h")}
                        </button>
                      ) : (
                        <span className="muted">—</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {unassigned.length > 0 && data && (
          <section>
            <h3>
              {l("Tanpa penanggung jawab", "Unassigned")} <small className="muted">{unassigned.length}</small>
            </h3>
            <p className="muted small drag-hint">
              {l(
                "Seret ke baris orang, atau pakai pilihan di kanan.",
                "Drag onto a person's row, or use the picker.",
              )}
            </p>
            <TaskList
              tasks={unassigned.slice(0, 30)}
              people={data.people}
              from={null}
              onAssign={reassign}
              onDrag={setDrag}
              nf={nf}
            />
          </section>
        )}
        <p className="muted small">
          {l(
            "Beban = estimasi dikurangi jam tercatat, dibagi rata antar penanggung jawab dan hari kerja. Kapasitas mengikuti jadwal kerja, hari libur, dan cuti yang disetujui. Hanya proyek yang bisa Anda buka yang dihitung.",
            "Load = estimate minus logged hours, split evenly across assignees and working days. Capacity follows work schedules, holidays, and approved leave. Only projects you can open are counted.",
          )}
        </p>
      </section>
      {cell && data && (
        <Modal
          open
          side
          title={`${cell.person ? nameOf(cell.person) : ""} · ${
            cell.week === "all"
              ? l("Semua tugas", "All tasks")
              : cell.week === "none"
                ? l("Belum dijadwalkan", "Unscheduled")
                : range(data.weeks[cell.week]!)
          }`}
          onClose={() => setCell(null)}
        >
          {tasksOf(cell).length === 0 ? (
            <p className="muted">{l("Tidak ada tugas.", "No tasks.")}</p>
          ) : (
            <TaskList
              tasks={tasksOf(cell)}
              people={data.people}
              from={cell.person}
              onAssign={reassign}
              nf={nf}
            />
          )}
        </Modal>
      )}
    </>
  );
}

function TaskList({
  tasks,
  people,
  from,
  onAssign,
  onDrag,
  nf,
}: {
  tasks: Task[];
  people: PersonRow[];
  from: string | null;
  onAssign: (task: Task, from: string | null, to: string) => Promise<void>;
  onDrag?: (d: { task: string; from: string | null } | null) => void;
  nf: (v: number) => string;
}) {
  const { l, locale } = useI18n();
  return (
    <ul className="workload-tasks">
      {tasks.map((t) => (
        <li
          key={t.id}
          draggable={!!onDrag && t.canEdit}
          onDragStart={(e) => {
            e.dataTransfer.effectAllowed = "move";
            e.dataTransfer.setData("text/plain", t.name);
            onDrag?.({ task: t.id, from });
          }}
          onDragEnd={() => onDrag?.(null)}
        >
          <span className="workload-task-main">
            <Link href={`/projects/tasks/${t.id}`}>{t.name}</Link>
            <small className="muted">
              {t.projectCode} {t.projectName}
              {t.dateDeadline && (
                <>
                  {" · "}
                  <span className={t.overdue ? "text-danger" : ""}>{formatDate(t.dateDeadline, locale)}</span>
                </>
              )}
              {" · "}
              {t.estimate == null
                ? l("tanpa estimasi", "no estimate")
                : l(`sisa ${nf(t.remaining)} jam`, `${nf(t.remaining)} h left`)}
            </small>
          </span>
          {t.canEdit && (
            <select
              aria-label={l(`Alihkan ${t.name} ke`, `Reassign ${t.name} to`)}
              value=""
              onChange={(e) => e.target.value && void onAssign(t, from, e.target.value)}
            >
              <option value="">
                {from ? l("Alihkan ke…", "Move to…") : l("Tugaskan ke…", "Assign to…")}
              </option>
              {people
                .filter((p) => !t.assigneeIds.includes(p.employeeId))
                .map((p) => (
                  <option key={p.employeeId} value={p.employeeId}>
                    {p.name}
                  </option>
                ))}
            </select>
          )}
        </li>
      ))}
    </ul>
  );
}
