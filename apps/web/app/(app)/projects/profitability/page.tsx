"use client";

import { PROJECT_STATE_LABEL } from "@erp/shared";
import Link from "next/link";
import { useEffect, useState } from "react";
import { errorText } from "../../../../components/project/common";
import { api, latest } from "../../../../lib/api";
import { money } from "../../../../lib/format";
import { useI18n } from "../../../../lib/i18n";

interface Row {
  id: string;
  code: string;
  name: string;
  state: keyof typeof PROJECT_STATE_LABEL;
  partnerName: string | null;
  budgetCost: number | null;
  revenue: number;
  laborCost: number;
  directCost: number;
  totalCost: number;
  margin: number;
  marginPct: number | null;
  wip: number;
}
interface Report {
  rows: Row[];
  total: {
    revenue: number;
    laborCost: number;
    directCost: number;
    totalCost: number;
    margin: number;
    marginPct: number | null;
    wip: number;
  };
}

/** Laporan profitabilitas semua proyek: pendapatan, biaya tenaga kerja & langsung, margin, WIP. */
export default function ProjectProfitabilityPage() {
  const { l, locale } = useI18n();
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [state, setState] = useState("all");
  const [data, setData] = useState<Report | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const q = new URLSearchParams({ state });
    if (from) q.set("from", from);
    if (to) q.set("to", to);
    latest("projects/profitability", api<Report>(`/project-profitability?${q}`)).then(setData, (e) =>
      setError(errorText(e)),
    );
  }, [from, to, state]);
  const m = (v: number) => money(v, locale, 0);
  const pct = (v: number | null) => (v == null ? "—" : `${v}%`);
  return (
    <>
      <header className="toolbar">
        <h1>{l("Profitabilitas Proyek", "Project Profitability")}</h1>
      </header>
      <section className="panel stack">
        <div className="inline-panel">
          <label className="field">
            <span>{l("Dari", "From")}</span>
            <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
          </label>
          <label className="field">
            <span>{l("Sampai", "To")}</span>
            <input type="date" value={to} onChange={(e) => setTo(e.target.value)} />
          </label>
          <label className="field">
            <span>{l("Status", "Status")}</span>
            <select value={state} onChange={(e) => setState(e.target.value)}>
              <option value="all">{l("Semua", "All")}</option>
              {Object.entries(PROJECT_STATE_LABEL).map(([k, [id, en]]) => (
                <option key={k} value={k}>
                  {l(id, en)}
                </option>
              ))}
            </select>
          </label>
        </div>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        {data && data.rows.length === 0 && (
          <p className="muted">{l("Belum ada proyek.", "No projects yet.")}</p>
        )}
        {data && data.rows.length > 0 && (
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>{l("Proyek", "Project")}</th>
                  <th className="num">{l("Pendapatan", "Revenue")}</th>
                  <th className="num">{l("Tenaga kerja", "Labor")}</th>
                  <th className="num">{l("Biaya langsung", "Direct cost")}</th>
                  <th className="num">{l("Margin", "Margin")}</th>
                  <th className="num">%</th>
                  <th className="num">{l("Belum ditagih", "Unbilled")}</th>
                </tr>
              </thead>
              <tbody>
                {data.rows.map((r) => (
                  <tr key={r.id}>
                    <td>
                      <Link href={`/projects/${r.id}`}>
                        <strong>{r.code}</strong> {r.name}
                      </Link>
                      <br />
                      <small className="muted">
                        {[r.partnerName, l(PROJECT_STATE_LABEL[r.state][0], PROJECT_STATE_LABEL[r.state][1])]
                          .filter(Boolean)
                          .join(" · ")}
                      </small>
                    </td>
                    <td className="num">{m(r.revenue)}</td>
                    <td className="num">{m(r.laborCost)}</td>
                    <td className="num">{m(r.directCost)}</td>
                    <td className={`num${r.margin < 0 ? " overdue" : ""}`}>{m(r.margin)}</td>
                    <td className="num">{pct(r.marginPct)}</td>
                    <td className="num">{m(r.wip)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <th>{l("Total", "Total")}</th>
                  <td className="num">{m(data.total.revenue)}</td>
                  <td className="num">{m(data.total.laborCost)}</td>
                  <td className="num">{m(data.total.directCost)}</td>
                  <td className={`num${data.total.margin < 0 ? " overdue" : ""}`}>
                    <strong>{m(data.total.margin)}</strong>
                  </td>
                  <td className="num">{pct(data.total.marginPct)}</td>
                  <td className="num">{m(data.total.wip)}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        )}
        <p className="muted small">
          {l(
            "Pendapatan & biaya langsung dari jurnal terposting bertanda proyek; biaya tenaga kerja dari timesheet disetujui.",
            "Revenue & direct cost from posted entries tagged with the project; labor cost from approved timesheets.",
          )}
        </p>
      </section>
    </>
  );
}
