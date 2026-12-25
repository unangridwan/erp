"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { api, latest } from "../../lib/api";
import { formatDate, money } from "../../lib/format";
import { useI18n } from "../../lib/i18n";
import { errorText, todayIso, type Project } from "./common";
import { NumberInput } from "../number-input";

interface Profit {
  revenue: number;
  directCost: number;
  laborCost: number;
  totalCost: number;
  margin: number;
  marginPct: number | null;
  approvedHours: number;
  billedHours: number;
  wip: number;
  budgetCost: number | null;
  fixedPrice: number | null;
  invoiced: number;
}
interface Billable {
  billingType: Project["billingType"];
  invoiced: number;
  fixedPrice: number | null;
  lines: { kind: string; name: string; quantity: number; priceUnit: number; amount: number }[];
  total: number;
}
interface Milestone {
  id: string;
  name: string;
  amount: string;
  dateDeadline: string | null;
  reachedAt: string | null;
  billed: boolean;
  invoiceName: string | null;
}

/** Keuangan proyek: profitabilitas, milestone, dan pembuatan faktur pelanggan. */
export function ProjectFinance({ project, canBill }: { project: Project; canBill: boolean }) {
  const { l, locale } = useI18n();
  const [profit, setProfit] = useState<Profit | null>(null);
  const [bill, setBill] = useState<Billable | null>(null);
  const [milestones, setMilestones] = useState<Milestone[]>([]);
  const [to, setTo] = useState(todayIso);
  const [percent, setPercent] = useState("100");
  const [newMs, setNewMs] = useState({ name: "", amount: "", dateDeadline: "" });
  const [created, setCreated] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      const q = new URLSearchParams();
      if (project.billingType === "time_material") q.set("to", to);
      if (project.billingType === "fixed" && percent) q.set("percent", percent);
      const [p, b, m] = await Promise.all([
        api<Profit>(`/projects/${project.id}/profitability`),
        latest("project/project-finance", api<Billable>(`/projects/${project.id}/billable?${q}`)),
        project.billingType === "milestone"
          ? api<Milestone[]>(`/projects/${project.id}/milestones`)
          : Promise.resolve([] as Milestone[]),
      ]);
      setProfit(p);
      setBill(b);
      setMilestones(m);
    } catch (e) {
      setError(errorText(e));
    }
  }, [project.id, project.billingType, to, percent]);
  useEffect(() => {
    void load();
  }, [load]);
  const run = async (fn: () => Promise<unknown>) => {
    setError(null);
    try {
      await fn();
      await load();
    } catch (e) {
      setError(errorText(e));
    }
  };
  const m = (v: number) => money(v, locale, 0);
  return (
    <div className="stack">
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {profit && (
        <ul className="grid">
          <li className="card">
            <span>{l("Pendapatan (terposting)", "Revenue (posted)")}</span>
            <strong>{m(profit.revenue)}</strong>
            <small className="muted">
              {l("ditagih", "invoiced")} {m(profit.invoiced)}
            </small>
          </li>
          <li className="card">
            <span>{l("Biaya", "Cost")}</span>
            <strong>{m(profit.totalCost)}</strong>
            <small className="muted">
              {l("tenaga kerja", "labor")} {m(profit.laborCost)} · {l("langsung", "direct")}{" "}
              {m(profit.directCost)}
            </small>
          </li>
          <li className="card">
            <span>{l("Margin", "Margin")}</span>
            <strong className={profit.margin < 0 ? "overdue" : undefined}>
              {m(profit.margin)}
              {profit.marginPct != null && <small className="muted"> ({profit.marginPct}%)</small>}
            </strong>
            {profit.budgetCost != null && (
              <small className="muted">
                {l("anggaran biaya", "cost budget")} {m(profit.budgetCost)}
              </small>
            )}
          </li>
          <li className="card">
            <span>{l("Belum ditagih (WIP)", "Unbilled (WIP)")}</span>
            <strong>{m(profit.wip)}</strong>
            <small className="muted">
              {profit.billedHours} / {profit.approvedHours} {l("jam tertagih", "hours billed")}
            </small>
          </li>
        </ul>
      )}
      <p className="muted small">
        {l(
          "Pendapatan & biaya langsung dari jurnal terposting yang ditandai proyek (faktur, tagihan pemasok, klaim biaya). Biaya tenaga kerja = timesheet disetujui × biaya per jam (biaya manajemen; gaji tetap dijurnal lewat payroll).",
          "Revenue & direct cost come from posted entries tagged with the project (invoices, vendor bills, expense claims). Labor cost = approved timesheets × hourly cost (management cost; wages are journaled by payroll).",
        )}
      </p>

      {project.billingType === "milestone" && (
        <section>
          <h3>{l("Milestone", "Milestones")}</h3>
          {milestones.length === 0 ? (
            <p className="muted">{l("Belum ada milestone.", "No milestones yet.")}</p>
          ) : (
            <div className="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th>{l("Milestone", "Milestone")}</th>
                    <th className="num">{l("Nilai", "Amount")}</th>
                    <th>{l("Tenggat", "Due")}</th>
                    <th>{l("Status", "Status")}</th>
                    {canBill && <th />}
                  </tr>
                </thead>
                <tbody>
                  {milestones.map((x) => (
                    <tr key={x.id}>
                      <td>{x.name}</td>
                      <td className="num">{money(x.amount, locale, 0)}</td>
                      <td>{x.dateDeadline ? formatDate(x.dateDeadline, locale) : "—"}</td>
                      <td>
                        {x.billed
                          ? `${l("Ditagih", "Invoiced")} ${x.invoiceName ?? ""}`
                          : x.reachedAt
                            ? `${l("Tercapai", "Reached")} ${formatDate(x.reachedAt, locale)}`
                            : l("Belum tercapai", "Not reached")}
                      </td>
                      {canBill && (
                        <td>
                          {!x.billed && (
                            <>
                              <button
                                type="button"
                                className="link"
                                onClick={() =>
                                  void run(() =>
                                    api(`/project-milestones/${x.id}/reach`, {
                                      method: "POST",
                                      body: x.reachedAt ? { undo: true } : {},
                                    }),
                                  )
                                }
                              >
                                {x.reachedAt
                                  ? l("Batal tercapai", "Undo reached")
                                  : l("Tandai tercapai", "Mark reached")}
                              </button>{" "}
                              <button
                                type="button"
                                className="link"
                                onClick={() =>
                                  void run(() => api(`/project-milestones/${x.id}`, { method: "DELETE" }))
                                }
                              >
                                {l("Hapus", "Delete")}
                              </button>
                            </>
                          )}
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {canBill && (
            <form
              className="inline-panel"
              onSubmit={(e) => {
                e.preventDefault();
                void run(async () => {
                  await api(`/projects/${project.id}/milestones`, {
                    method: "POST",
                    body: {
                      name: newMs.name,
                      amount: newMs.amount,
                      dateDeadline: newMs.dateDeadline || null,
                      sequence: (milestones.length + 1) * 10,
                    },
                  });
                  setNewMs({ name: "", amount: "", dateDeadline: "" });
                });
              }}
            >
              <label className="field">
                <span>{l("Milestone baru", "New milestone")}</span>
                <input
                  required
                  value={newMs.name}
                  onChange={(e) => setNewMs({ ...newMs, name: e.target.value })}
                />
              </label>
              <label className="field">
                <span>{l("Nilai (Rp)", "Amount")}</span>
                <NumberInput
                  required
                  className="num"
                  inputMode="decimal"
                  value={newMs.amount}
                  onChange={(e) => setNewMs({ ...newMs, amount: e.target.value })}
                />
              </label>
              <label className="field">
                <span>{l("Tenggat", "Due")}</span>
                <input
                  type="date"
                  value={newMs.dateDeadline}
                  onChange={(e) => setNewMs({ ...newMs, dateDeadline: e.target.value })}
                />
              </label>
              <button className="primary">{l("Tambah", "Add")}</button>
            </form>
          )}
        </section>
      )}

      {project.billingType !== "none" && bill && (
        <section>
          <h3>{l("Siap ditagih", "Ready to invoice")}</h3>
          <div className="inline-panel">
            {project.billingType === "time_material" && (
              <label className="field">
                <span>{l("Timesheet sampai tanggal", "Timesheets up to")}</span>
                <input type="date" value={to} onChange={(e) => setTo(e.target.value)} />
              </label>
            )}
            {project.billingType === "fixed" && (
              <label className="field">
                <span>
                  {l("Termin (%) dari nilai kontrak", "Installment (%) of contract value")}{" "}
                  {bill.fixedPrice != null && <small className="muted">{m(bill.fixedPrice)}</small>}
                </span>
                <NumberInput
                  className="num"
                  inputMode="decimal"
                  value={percent}
                  onChange={(e) => setPercent(e.target.value)}
                />
              </label>
            )}
          </div>
          {bill.lines.length === 0 ? (
            <p className="muted">{l("Belum ada yang bisa ditagih.", "Nothing to invoice yet.")}</p>
          ) : (
            <div className="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th>{l("Uraian", "Description")}</th>
                    <th className="num">{l("Jml", "Qty")}</th>
                    <th className="num">{l("Harga", "Price")}</th>
                    <th className="num">{l("Subtotal", "Subtotal")}</th>
                  </tr>
                </thead>
                <tbody>
                  {bill.lines.map((x, i) => (
                    <tr key={i}>
                      <td>{x.name}</td>
                      <td className="num">{x.quantity}</td>
                      <td className="num">{m(x.priceUnit)}</td>
                      <td className="num">{m(x.amount)}</td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr>
                    <th colSpan={3}>{l("Total (sebelum pajak)", "Total (before tax)")}</th>
                    <td className="num">
                      <strong>{m(bill.total)}</strong>
                    </td>
                  </tr>
                </tfoot>
              </table>
            </div>
          )}
          {canBill && bill.lines.length > 0 && (
            <div className="inline-panel">
              <button
                type="button"
                className="primary"
                onClick={() =>
                  void run(async () => {
                    const body: Record<string, unknown> = {};
                    if (project.billingType === "time_material") body.to = to;
                    if (project.billingType === "fixed") body.percent = Number(percent) || 100;
                    const r = await api<{ moveId: string }>(`/projects/${project.id}/invoice`, {
                      method: "POST",
                      body,
                    });
                    setCreated(r.moveId);
                  })
                }
              >
                {l("Buat draf faktur", "Create draft invoice")}
              </button>
            </div>
          )}
          {created && (
            <p>
              {l("Draf faktur dibuat:", "Draft invoice created:")}{" "}
              <Link href={`/accounting/moves/${created}`}>{l("buka faktur", "open invoice")}</Link>
            </p>
          )}
        </section>
      )}
    </div>
  );
}
