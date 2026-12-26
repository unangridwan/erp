"use client";

import { TIMESHEET_STATE_LABEL } from "@erp/shared";
import { useCallback, useEffect, useMemo, useState } from "react";
import { api, latest } from "../../lib/api";
import { formatDate } from "../../lib/format";
import { useI18n } from "../../lib/i18n";
import { STATE_CLASS, addDays, errorText, mondayOf, todayIso } from "./common";
import type { TimesheetRow } from "./project-panels";
import { NumberInput } from "../number-input";

interface MyProject {
  id: string;
  code: string;
  name: string;
  tasks: { id: string; name: string }[];
}
interface Line {
  projectId: string;
  taskId: string;
  hours: Record<string, string>;
}

const lineKey = (projectId: string, taskId: string | null) => `${projectId}|${taskId ?? ""}`;

/** Isian timesheet satu minggu: baris proyek/tugas × hari, simpan sebagai draf lalu ajukan. */
export function MyTimesheet() {
  const { l, locale } = useI18n();
  const [week, setWeek] = useState(() => mondayOf(todayIso()));
  const [projects, setProjects] = useState<MyProject[] | null>(null);
  const [entries, setEntries] = useState<TimesheetRow[]>([]);
  const [lines, setLines] = useState<Line[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const days = useMemo(() => Array.from({ length: 7 }, (_, i) => addDays(week, i)), [week]);
  const load = useCallback(async () => {
    setError(null);
    try {
      const [p, e] = await Promise.all([
        api<MyProject[]>("/me/timesheet-projects"),
        latest(
          "project/my-timesheet",
          api<TimesheetRow[]>(`/me/timesheets?from=${week}&to=${addDays(week, 6)}`),
        ),
      ]);
      setProjects(p);
      setEntries(e);
      const map = new Map<string, Line>();
      for (const x of e) {
        if (x.state === "rejected") continue;
        const taskId = x.taskId;
        const k = lineKey(x.projectId, taskId);
        const line = map.get(k) ?? { projectId: x.projectId, taskId: taskId ?? "", hours: {} };
        line.hours[x.date] = String(Number(line.hours[x.date] ?? 0) + Number(x.hours));
        map.set(k, line);
      }
      setLines(
        map.size ? [...map.values()] : p.length ? [{ projectId: p[0]!.id, taskId: "", hours: {} }] : [],
      );
    } catch (err) {
      setError(errorText(err));
    }
  }, [week]);
  useEffect(() => {
    void load();
  }, [load]);
  const locked = (projectId: string, taskId: string, date: string) =>
    entries.some(
      (x) =>
        x.projectId === projectId &&
        (x.taskId ?? "") === taskId &&
        x.date === date &&
        (x.state === "submitted" || x.state === "approved"),
    );
  const dayTotal = (date: string) => lines.reduce((s, ln) => s + Number(ln.hours[date] || 0), 0);
  const save = async () => {
    setError(null);
    setNotice(null);
    try {
      await api("/me/timesheets/week", {
        method: "PUT",
        body: {
          weekStart: week,
          rows: lines.map((ln) => ({
            projectId: ln.projectId,
            taskId: ln.taskId || null,
            hours: Object.fromEntries(days.map((d) => [d, Number(ln.hours[d] || 0)])),
          })),
        },
      });
      setNotice(l("Draf tersimpan.", "Draft saved."));
      await load();
      return true;
    } catch (e) {
      setError(errorText(e));
      return false;
    }
  };
  const submit = async () => {
    if (!(await save())) return;
    try {
      const r = await api<{ count: number }>("/me/timesheets/submit", {
        method: "POST",
        body: { from: week, to: addDays(week, 6) },
      });
      setNotice(
        l(
          `${r.count} baris diajukan ke manajer proyek.`,
          `${r.count} entries submitted to the project manager.`,
        ),
      );
      await load();
    } catch (e) {
      setError(errorText(e));
    }
  };
  if (!projects)
    return error ? <p className="error">{error}</p> : <p className="muted">{l("Memuat…", "Loading…")}</p>;
  if (projects.length === 0)
    return (
      <p className="muted">
        {l(
          "Anda belum menjadi anggota proyek yang berjalan. Minta manajer proyek menambahkan Anda.",
          "You are not a member of an active project yet. Ask a project manager to add you.",
        )}
      </p>
    );
  const weekday = (d: string) =>
    new Date(`${d}T00:00:00Z`).toLocaleDateString(locale === "id" ? "id-ID" : "en-US", {
      weekday: "short",
      day: "numeric",
      timeZone: "UTC",
    });
  const states = new Map<string, number>();
  for (const e of entries) states.set(e.state, (states.get(e.state) ?? 0) + Number(e.hours));
  return (
    <div className="stack">
      <div className="cal-nav">
        <button
          type="button"
          aria-label={l("Minggu sebelumnya", "Previous week")}
          onClick={() => setWeek(addDays(week, -7))}
        >
          ‹
        </button>
        <strong>
          {formatDate(week, locale)} – {formatDate(addDays(week, 6), locale)}
        </strong>
        <button
          type="button"
          aria-label={l("Minggu berikutnya", "Next week")}
          onClick={() => setWeek(addDays(week, 7))}
        >
          ›
        </button>
        <button type="button" className="link" onClick={() => setWeek(mondayOf(todayIso()))}>
          {l("Minggu ini", "This week")}
        </button>
      </div>
      <p className="muted">
        {[...states.entries()]
          .map(
            ([s, h]) =>
              `${l(TIMESHEET_STATE_LABEL[s as "draft"][0], TIMESHEET_STATE_LABEL[s as "draft"][1])}: ${h}`,
          )
          .join(" · ") || l("Belum ada jam minggu ini.", "No hours this week yet.")}
      </p>
      <div className="table-scroll">
        <table className="week-grid no-stack">
          <thead>
            <tr>
              <th>{l("Proyek / tugas", "Project / task")}</th>
              {days.map((d, i) => (
                <th key={d} className={`num${i >= 5 ? " weekend" : ""}`}>
                  {weekday(d)}
                </th>
              ))}
              <th className="num">{l("Total", "Total")}</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {lines.map((ln, i) => {
              const proj = projects.find((p) => p.id === ln.projectId);
              return (
                <tr key={i}>
                  <td>
                    <select
                      aria-label={l("Proyek", "Project")}
                      value={ln.projectId}
                      onChange={(e) =>
                        setLines(
                          lines.map((x, j) =>
                            j === i ? { ...x, projectId: e.target.value, taskId: "" } : x,
                          ),
                        )
                      }
                    >
                      {projects.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.code} {p.name}
                        </option>
                      ))}
                    </select>
                    <br />
                    <select
                      aria-label={l("Tugas", "Task")}
                      value={ln.taskId}
                      onChange={(e) =>
                        setLines(lines.map((x, j) => (j === i ? { ...x, taskId: e.target.value } : x)))
                      }
                    >
                      <option value="">{l("— tanpa tugas —", "— no task —")}</option>
                      {(proj?.tasks ?? []).map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.name}
                        </option>
                      ))}
                    </select>
                  </td>
                  {days.map((d, k) => (
                    <td key={d} className={k >= 5 ? "weekend" : undefined}>
                      <NumberInput
                        className="num"
                        inputMode="decimal"
                        aria-label={`${proj?.code ?? ""} ${d}`}
                        title={
                          locked(ln.projectId, ln.taskId, d)
                            ? l("Sudah diajukan/disetujui", "Already submitted/approved")
                            : undefined
                        }
                        value={ln.hours[d] ?? ""}
                        onChange={(e) =>
                          setLines(
                            lines.map((x, j) =>
                              j === i
                                ? { ...x, hours: { ...x.hours, [d]: e.target.value.replace(",", ".") } }
                                : x,
                            ),
                          )
                        }
                      />
                    </td>
                  ))}
                  <td className="num">{days.reduce((s, d) => s + Number(ln.hours[d] || 0), 0)}</td>
                  <td>
                    <button
                      type="button"
                      className="link"
                      onClick={() => setLines(lines.map((x, j) => (j === i ? { ...x, hours: {} } : x)))}
                    >
                      {l("Kosongkan", "Clear")}
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
          <tfoot>
            <tr>
              <th>{l("Total per hari", "Daily total")}</th>
              {days.map((d) => (
                <td key={d} className={`num${dayTotal(d) > 24 ? " overdue" : ""}`}>
                  {dayTotal(d) || ""}
                </td>
              ))}
              <td className="num">
                <strong>{days.reduce((s, d) => s + dayTotal(d), 0)}</strong>
              </td>
              <td />
            </tr>
          </tfoot>
        </table>
      </div>
      <div className="inline-panel">
        <button
          type="button"
          onClick={() => setLines([...lines, { projectId: projects[0]!.id, taskId: "", hours: {} }])}
        >
          + {l("Baris", "Row")}
        </button>
        <button type="button" onClick={() => void save()}>
          {l("Simpan draf", "Save draft")}
        </button>
        <button type="button" className="primary" onClick={() => void submit()}>
          {l("Simpan & ajukan", "Save & submit")}
        </button>
      </div>
      {notice && <p className="muted">{notice}</p>}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {entries.some((e) => e.state === "rejected") && (
        <div>
          <h3>{l("Ditolak — perbaiki lalu ajukan ulang", "Rejected — fix and resubmit")}</h3>
          <ul className="plain-list">
            {entries
              .filter((e) => e.state === "rejected")
              .map((e) => (
                <li key={e.id}>
                  <span className={`badge ${STATE_CLASS.rejected}`}>{formatDate(e.date, locale)}</span>{" "}
                  {e.projectCode} {e.taskName ?? ""} · {Number(e.hours)} {l("jam", "h")}
                  {e.rejectReason && <small className="muted"> — {e.rejectReason}</small>}
                </li>
              ))}
          </ul>
        </div>
      )}
    </div>
  );
}
