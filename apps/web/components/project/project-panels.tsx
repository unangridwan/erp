"use client";

import { TIMESHEET_STATE_LABEL } from "@erp/shared";
import { useCallback, useEffect, useState } from "react";
import { api, latest } from "../../lib/api";
import { formatDate, money } from "../../lib/format";
import { useI18n } from "../../lib/i18n";
import { RefSelect } from "../ref-select";
import { STATE_CLASS, errorText, type Project } from "./common";
import { NumberInput } from "../number-input";

interface Summary {
  hours: {
    draft: number;
    submitted: number;
    approved: number;
    rejected: number;
    billed: number;
    total: number;
  };
  cost: number;
  budgetHours: number | null;
  budgetCost: number | null;
  tasks: { total: number; done: number; overdue: number };
  progress: { hoursPct: number | null; costPct: number | null; tasksPct: number | null };
  members: { employeeId: string; name: string; hours: number; approved: number; cost: number }[];
  tasksHours: { taskId: string | null; name: string; estimate: number | null; hours: number }[];
}

function Meter({ pct }: { pct: number | null }) {
  if (pct == null) return null;
  const tone = pct >= 100 ? "bad" : pct >= 90 ? "warn" : "ok";
  return (
    <span className={`meter ${tone}`} role="img" aria-label={`${pct}%`}>
      <span style={{ width: `${Math.min(pct, 100)}%` }} />
    </span>
  );
}

/** Ringkasan proyek: jam per status, biaya terhadap anggaran, progres tugas, jam per anggota & tugas. */
export function ProjectSummary({ projectId }: { projectId: string }) {
  const { l, locale } = useI18n();
  const [s, setS] = useState<Summary | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api<Summary>(`/projects/${projectId}/summary`).then(setS, (e) => setError(errorText(e)));
  }, [projectId]);
  if (error)
    return (
      <p className="error" role="alert">
        {error}
      </p>
    );
  if (!s) return null;
  const nf = (v: number) =>
    v.toLocaleString(locale === "id" ? "id-ID" : "en-US", { maximumFractionDigits: 2 });
  return (
    <div className="stack">
      <ul className="grid">
        <li className="card">
          <span>{l("Jam tercatat", "Hours logged")}</span>
          <strong>
            {nf(s.hours.total)}
            {s.budgetHours != null && <small className="muted"> / {nf(s.budgetHours)}</small>}
          </strong>
          <Meter pct={s.progress.hoursPct} />
        </li>
        <li className="card">
          <span>{l("Biaya (disetujui)", "Cost (approved)")}</span>
          <strong>
            {money(s.cost, locale, 0)}
            {s.budgetCost != null && <small className="muted"> / {money(s.budgetCost, locale, 0)}</small>}
          </strong>
          <Meter pct={s.progress.costPct} />
        </li>
        <li className="card">
          <span>{l("Tugas selesai", "Tasks done")}</span>
          <strong>
            {s.tasks.done} / {s.tasks.total}
          </strong>
          {s.tasks.overdue > 0 && (
            <small className="overdue">
              {s.tasks.overdue} {l("lewat tenggat", "overdue")}
            </small>
          )}
        </li>
        <li className="card">
          <span>{l("Menunggu persetujuan", "Awaiting approval")}</span>
          <strong>
            {nf(s.hours.submitted)} {l("jam", "h")}
          </strong>
          <small className="muted">
            {l("draf", "draft")} {nf(s.hours.draft)} · {l("tertagih", "billed")} {nf(s.hours.billed)}
          </small>
        </li>
      </ul>
      <div className="grid-2">
        <section>
          <h3>{l("Per anggota", "By member")}</h3>
          {s.members.length === 0 ? (
            <p className="muted">—</p>
          ) : (
            <div className="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th>{l("Anggota", "Member")}</th>
                    <th className="num">{l("Jam", "Hours")}</th>
                    <th className="num">{l("Disetujui", "Approved")}</th>
                    <th className="num">{l("Biaya", "Cost")}</th>
                  </tr>
                </thead>
                <tbody>
                  {s.members.map((m) => (
                    <tr key={m.employeeId}>
                      <td>{m.name}</td>
                      <td className="num">{nf(m.hours)}</td>
                      <td className="num">{nf(m.approved)}</td>
                      <td className="num">{money(m.cost, locale, 0)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
        <section>
          <h3>{l("Per tugas", "By task")}</h3>
          {s.tasksHours.length === 0 ? (
            <p className="muted">—</p>
          ) : (
            <div className="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th>{l("Tugas", "Task")}</th>
                    <th className="num">{l("Jam", "Hours")}</th>
                    <th className="num">{l("Estimasi", "Estimate")}</th>
                  </tr>
                </thead>
                <tbody>
                  {s.tasksHours.map((t) => (
                    <tr key={t.taskId ?? "none"}>
                      <td>{t.name}</td>
                      <td className={`num${t.estimate != null && t.hours > t.estimate ? " overdue" : ""}`}>
                        {nf(t.hours)}
                      </td>
                      <td className="num">{t.estimate == null ? "—" : nf(t.estimate)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}

type MemberRow = { employeeId: string; name?: string; role: string; costRate: string; billRate: string };

/** Anggota proyek: karyawan, peran, tarif biaya & tagih per jam (opsional). */
export function ProjectMembers({
  project,
  writable,
  onSaved,
}: {
  project: Project;
  writable: boolean;
  onSaved: (p: Project) => void;
}) {
  const { l, locale } = useI18n();
  const toRows = (p: Project): MemberRow[] =>
    (p.members ?? []).map((m) => ({
      employeeId: m.employeeId,
      name: m.name,
      role: m.role ?? "",
      costRate: m.costRate ?? "",
      billRate: m.billRate ?? "",
    }));
  const [rows, setRows] = useState<MemberRow[]>(() => toRows(project));
  const [adding, setAdding] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const save = async () => {
    setError(null);
    try {
      const p = await api<Project>(`/projects/${project.id}/members`, {
        method: "PUT",
        body: {
          members: rows.map((r) => ({
            employeeId: r.employeeId,
            role: r.role || null,
            costRate: r.costRate || null,
            billRate: r.billRate || null,
          })),
        },
      });
      setRows(toRows(p));
      setSaved(true);
      onSaved(p);
    } catch (e) {
      setError(errorText(e));
    }
  };
  const upd = (i: number, k: keyof MemberRow, v: string) => {
    setSaved(false);
    setRows(rows.map((r, j) => (j === i ? { ...r, [k]: v } : r)));
  };
  return (
    <div className="stack">
      <p className="muted">
        {l(
          "Hanya anggota yang bisa mengisi timesheet proyek ini. Tarif biaya kosong = upah kontrak ÷ 173 (bulanan) atau ÷ 7 (harian); tarif tagih kosong = tarif proyek.",
          "Only members can log time on this project. Empty cost rate = contract wage ÷ 173 (monthly) or ÷ 7 (daily); empty billing rate = project rate.",
        )}
      </p>
      {rows.length === 0 ? (
        <p className="muted">{l("Belum ada anggota.", "No members yet.")}</p>
      ) : (
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>{l("Karyawan", "Employee")}</th>
                <th>{l("Peran", "Role")}</th>
                <th className="num">{l("Biaya/jam", "Cost/h")}</th>
                <th className="num">{l("Tagih/jam", "Bill/h")}</th>
                {writable && <th />}
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={r.employeeId}>
                  <td>{r.name ?? "…"}</td>
                  <td>
                    {writable ? (
                      <input
                        aria-label={l("Peran", "Role")}
                        value={r.role}
                        onChange={(e) => upd(i, "role", e.target.value)}
                      />
                    ) : (
                      r.role || "—"
                    )}
                  </td>
                  <td className="num">
                    {writable ? (
                      <NumberInput
                        className="num"
                        inputMode="decimal"
                        aria-label={l("Biaya per jam", "Cost per hour")}
                        placeholder={l("otomatis", "auto")}
                        value={r.costRate}
                        onChange={(e) => upd(i, "costRate", e.target.value)}
                      />
                    ) : r.costRate ? (
                      money(r.costRate, locale, 0)
                    ) : (
                      "—"
                    )}
                  </td>
                  <td className="num">
                    {writable ? (
                      <NumberInput
                        className="num"
                        inputMode="decimal"
                        aria-label={l("Tarif tagih per jam", "Billing rate per hour")}
                        placeholder={l("tarif proyek", "project rate")}
                        value={r.billRate}
                        onChange={(e) => upd(i, "billRate", e.target.value)}
                      />
                    ) : r.billRate ? (
                      money(r.billRate, locale, 0)
                    ) : (
                      "—"
                    )}
                  </td>
                  {writable && (
                    <td>
                      <button
                        type="button"
                        className="link"
                        onClick={() => {
                          setSaved(false);
                          setRows(rows.filter((_, j) => j !== i));
                        }}
                      >
                        {l("Hapus", "Remove")}
                      </button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {writable && (
        <div className="inline-panel">
          <label className="field">
            <span>{l("Tambah anggota", "Add member")}</span>
            <RefSelect
              name="employeeId"
              resource="employees"
              display="name"
              value={adding}
              onChange={(v) => {
                setAdding("");
                if (v && !rows.some((r) => r.employeeId === v)) {
                  setSaved(false);
                  setRows([...rows, { employeeId: v, role: "", costRate: "", billRate: "" }]);
                }
              }}
            />
          </label>
          <button type="button" className="primary" onClick={() => void save()}>
            {l("Simpan anggota", "Save members")}
          </button>
          {saved && <span className="muted">{l("Tersimpan.", "Saved.")}</span>}
        </div>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

export interface TimesheetRow {
  id: string;
  date: string;
  hours: string;
  employeeId: string;
  employeeName: string;
  projectId: string;
  projectCode: string;
  projectName: string;
  taskId: string | null;
  taskName: string | null;
  description: string | null;
  billable: boolean;
  state: "draft" | "submitted" | "approved" | "rejected";
  costAmount: string | null;
  rejectReason: string | null;
}

/**
 * Daftar timesheet (per proyek atau semua) dengan pilihan setujui/tolak massal untuk yang diajukan. `approve` = mode
 * antrean persetujuan.
 */
export function TimesheetTable({
  query,
  approve,
  showProject,
}: {
  query: string;
  approve?: boolean;
  showProject?: boolean;
}) {
  const { l, locale } = useI18n();
  const [rows, setRows] = useState<TimesheetRow[] | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(
    () =>
      latest(
        "project/project-panels",
        api<TimesheetRow[]>(approve ? "/timesheets/to-approve" : `/timesheets?${query}`),
      ).then(
        (r) => {
          setRows(r);
          setPicked(new Set());
        },
        (e) => setError(errorText(e)),
      ),
    [approve, query],
  );
  useEffect(() => {
    void load();
  }, [load]);
  const decide = async (kind: "approve" | "reject") => {
    setError(null);
    try {
      await api(`/timesheets/${kind}`, {
        method: "POST",
        body: { ids: [...picked], reason: reason || null },
      });
      setReason("");
      await load();
    } catch (e) {
      setError(errorText(e));
    }
  };
  if (!rows) return error ? <p className="error">{error}</p> : null;
  const selectable = rows.filter((r) => r.state === "submitted");
  const total = rows.reduce((s, r) => s + Number(r.hours), 0);
  const nf = (v: number) =>
    v.toLocaleString(locale === "id" ? "id-ID" : "en-US", { maximumFractionDigits: 2 });
  return (
    <div className="stack">
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {rows.length === 0 ? (
        <p className="muted">
          {approve
            ? l("Tidak ada timesheet yang menunggu.", "No timesheets waiting.")
            : l("Belum ada timesheet.", "No timesheets yet.")}
        </p>
      ) : (
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                {selectable.length > 0 && (
                  <th className="col-check">
                    <input
                      type="checkbox"
                      aria-label={l("Pilih semua", "Select all")}
                      checked={picked.size === selectable.length}
                      onChange={(e) =>
                        setPicked(e.target.checked ? new Set(selectable.map((r) => r.id)) : new Set())
                      }
                    />
                  </th>
                )}
                <th>{l("Tanggal", "Date")}</th>
                <th>{l("Karyawan", "Employee")}</th>
                {showProject && <th>{l("Proyek", "Project")}</th>}
                <th>{l("Tugas / keterangan", "Task / note")}</th>
                <th className="num">{l("Jam", "Hours")}</th>
                <th>{l("Status", "Status")}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  {selectable.length > 0 && (
                    <td className="col-check">
                      {r.state === "submitted" && (
                        <input
                          type="checkbox"
                          aria-label={`${r.employeeName} ${r.date}`}
                          checked={picked.has(r.id)}
                          onChange={(e) => {
                            const next = new Set(picked);
                            if (e.target.checked) next.add(r.id);
                            else next.delete(r.id);
                            setPicked(next);
                          }}
                        />
                      )}
                    </td>
                  )}
                  <td>{formatDate(r.date, locale)}</td>
                  <td>{r.employeeName}</td>
                  {showProject && (
                    <td className="wrap">
                      <strong>{r.projectCode}</strong> {r.projectName}
                    </td>
                  )}
                  <td className="wrap">
                    {r.taskName ?? "—"}
                    {r.description && <small className="muted"> · {r.description}</small>}
                    {!r.billable && <small className="muted"> · {l("tidak ditagih", "non-billable")}</small>}
                    {r.rejectReason && <small className="error"> · {r.rejectReason}</small>}
                  </td>
                  <td className="num">{nf(Number(r.hours))}</td>
                  <td>
                    <span className={`badge ${STATE_CLASS[r.state] ?? ""}`}>
                      {l(TIMESHEET_STATE_LABEL[r.state][0], TIMESHEET_STATE_LABEL[r.state][1])}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <th colSpan={(selectable.length > 0 ? 1 : 0) + (showProject ? 4 : 3)}>
                  {l("Total", "Total")}
                </th>
                <td className="num">
                  <strong>{nf(total)}</strong>
                </td>
                <td />
              </tr>
            </tfoot>
          </table>
        </div>
      )}
      {picked.size > 0 && (
        <div className="inline-panel">
          <button type="button" className="primary" onClick={() => void decide("approve")}>
            {l(`Setujui ${picked.size}`, `Approve ${picked.size}`)}
          </button>
          <label className="field">
            <span>{l("Alasan tolak", "Rejection reason")}</span>
            <input value={reason} onChange={(e) => setReason(e.target.value)} />
          </label>
          <button type="button" className="danger" onClick={() => void decide("reject")}>
            {l(`Tolak ${picked.size}`, `Reject ${picked.size}`)}
          </button>
        </div>
      )}
    </div>
  );
}
