"use client";

import { PROJECT_STATE_LABEL } from "@erp/shared";
import Link from "next/link";
import { useEffect, useState } from "react";
import { STATE_CLASS, errorText, type Project } from "../../../components/project/common";
import { useMe } from "../../../components/me-context";
import { TemplateDialog } from "../../../components/project/template-dialog";
import { api } from "../../../lib/api";
import { formatDate } from "../../../lib/format";
import { useI18n } from "../../../lib/i18n";
import { can } from "../../../lib/resources";

type Row = Project & { tasks: number; hours: number; cost: number };

/** Daftar proyek perusahaan aktif dengan jam & biaya tercatat. */
export default function ProjectsPage() {
  const { l, locale } = useI18n();
  const me = useMe();
  const [state, setState] = useState("active");
  const [q, setQ] = useState("");
  const [rows, setRows] = useState<Row[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [fromTemplate, setFromTemplate] = useState(false);
  useEffect(() => {
    const p = new URLSearchParams(state === "template" ? { templates: "1" } : { state });
    if (q.trim()) p.set("q", q.trim());
    api<Row[]>(`/projects?${p}`).then(setRows, (e) => setError(errorText(e)));
  }, [state, q]);
  const nf = (v: number) =>
    v.toLocaleString(locale === "id" ? "id-ID" : "en-US", { maximumFractionDigits: 2 });
  return (
    <>
      <header className="toolbar">
        <h1>{l("Proyek", "Projects")}</h1>
        {can(me.permissions, "project.write") && (
          <>
            <Link className="button primary" href="/projects/new">
              {l("Proyek baru", "New project")}
            </Link>
            <button type="button" onClick={() => setFromTemplate(true)}>
              {l("Dari template", "From template")}
            </button>
          </>
        )}
      </header>
      {fromTemplate && <TemplateDialog open onClose={() => setFromTemplate(false)} />}
      <section className="panel stack">
        <div className="inline-panel">
          <label className="field">
            <span>{l("Status", "Status")}</span>
            <select value={state} onChange={(e) => setState(e.target.value)}>
              <option value="all">{l("Semua", "All")}</option>
              {Object.entries(PROJECT_STATE_LABEL).map(([k, [id, en]]) => (
                <option key={k} value={k}>
                  {l(id, en)}
                </option>
              ))}
              <option value="template">{l("Template proyek", "Project templates")}</option>
            </select>
          </label>
          <label className="field">
            <span>{l("Cari", "Search")}</span>
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder={l("Kode / nama", "Code / name")}
            />
          </label>
        </div>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        {rows && rows.length === 0 && <p className="muted">{l("Belum ada proyek.", "No projects yet.")}</p>}
        {rows && rows.length > 0 && (
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>{l("Proyek", "Project")}</th>
                  <th>{l("Pelanggan", "Customer")}</th>
                  <th>{l("Manajer", "Manager")}</th>
                  <th>{l("Periode", "Period")}</th>
                  <th className="num">{l("Jam", "Hours")}</th>
                  <th className="num">{l("Anggaran jam", "Budget h")}</th>
                  <th>{l("Status", "Status")}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id}>
                    <td>
                      <Link href={`/projects/${r.id}`}>
                        <strong>{r.code}</strong> {r.name}
                      </Link>
                    </td>
                    <td>{r.partnerName ?? "—"}</td>
                    <td>{r.managerName ?? "—"}</td>
                    <td>
                      {r.dateStart ? formatDate(r.dateStart, locale) : "—"}
                      {r.dateEnd ? ` – ${formatDate(r.dateEnd, locale)}` : ""}
                    </td>
                    <td className="num">{nf(r.hours)}</td>
                    <td className="num">{r.budgetHours ? nf(Number(r.budgetHours)) : "—"}</td>
                    <td>
                      <span className={`badge ${STATE_CLASS[r.state] ?? ""}`}>
                        {l(PROJECT_STATE_LABEL[r.state][0], PROJECT_STATE_LABEL[r.state][1])}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}
