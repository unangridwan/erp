"use client";

import { useEffect, useState } from "react";
import { api, latest } from "../../lib/api";
import { download } from "../../lib/download";
import { money } from "../../lib/format";
import { useI18n } from "../../lib/i18n";
import { BarChart } from "./charts";
import { errorText } from "./hr-panels";

interface Row {
  companyId?: string;
  company: string;
  headcount: number;
  startHeadcount: number;
  hires: number;
  leavers: number;
  turnover: number | null;
  voluntaryTurnover: number | null;
  averageTenure: number;
  averageAge: number | null;
  male: number;
  female: number;
  laborCost: number | null;
  months: (number | null)[];
}

interface Group {
  year: number;
  companies: Row[];
  total: Row;
  months: string[];
}

const MONTHS_ID = ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des"];
const MONTHS_EN = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/**
 * Laporan SDM grup: ringkasan per perusahaan berdampingan + total grup dan tren headcount. Hanya perusahaan tempat
 * pengguna punya hak SDM; biaya tenaga kerja hanya tampil untuk perusahaan dengan hak payroll.
 */
export function GroupAnalytics({ year }: { year: number }) {
  const { l, locale } = useI18n();
  const [all, setAll] = useState<{ id: string; name: string }[] | null>(null);
  const [picked, setPicked] = useState<Set<string> | null>(null);
  const [data, setData] = useState<Group | null>(null);
  const [error, setError] = useState<string | null>(null);
  const ids = picked ? [...picked].sort().join(",") : "";
  const query = `year=${year}${ids ? `&companyIds=${ids}` : ""}`;
  useEffect(() => {
    if (picked && picked.size === 0) {
      setData(null);
      return;
    }
    setError(null);
    latest("hr/group-analytics", api<Group>(`/hr/analytics/group?${query}`)).then(
      (g) => {
        setData(g);
        if (!all) setAll(g.companies.map((c) => ({ id: c.companyId!, name: c.company })));
      },
      (e) => setError(errorText(e)),
    );
    // `all` hanya diisi dari muatan pertama (semua perusahaan yang bisa dibaca).
  }, [query, picked?.size]);
  const nf = (v: number) => v.toLocaleString(locale === "id" ? "id-ID" : "en-US");
  const pct = (v: number | null) => (v === null ? "—" : `${nf(v)}%`);
  const rows = data ? [...data.companies, data.total] : [];
  return (
    <section className="panel stack">
      <header className="toolbar">
        <h2>{l("Laporan SDM grup", "Group HR report")}</h2>
        <button
          type="button"
          disabled={!data}
          onClick={() =>
            download(
              `/hr/analytics/group?${query}&format=xlsx`,
              undefined,
              `analitik-sdm-grup-${year}.xlsx`,
            ).catch((e: Error) => setError(e.message))
          }
        >
          {l("Ekspor Excel", "Export Excel")}
        </button>
      </header>
      {all && all.length > 1 && (
        <div className="inline-panel" role="group" aria-label={l("Perusahaan", "Companies")}>
          {all.map((c) => (
            <label key={c.id} className="check">
              <input
                type="checkbox"
                checked={picked ? picked.has(c.id) : true}
                onChange={(e) => {
                  const next = new Set(picked ?? all.map((x) => x.id));
                  if (e.target.checked) next.add(c.id);
                  else next.delete(c.id);
                  setPicked(next);
                }}
              />{" "}
              {c.name}
            </label>
          ))}
        </div>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {picked?.size === 0 && (
        <p className="muted">{l("Pilih minimal satu perusahaan.", "Pick at least one company.")}</p>
      )}
      {data && (
        <>
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>{l("Perusahaan", "Company")}</th>
                  <th>{l("Awal tahun", "Start")}</th>
                  <th>{l("Headcount", "Headcount")}</th>
                  <th>{l("Masuk", "Hires")}</th>
                  <th>{l("Keluar", "Leavers")}</th>
                  <th>{l("Turnover", "Turnover")}</th>
                  <th>{l("Sukarela", "Voluntary")}</th>
                  <th>{l("Masa kerja", "Tenure")}</th>
                  <th>{l("Usia", "Age")}</th>
                  <th>{l("L / P", "M / F")}</th>
                  <th>{l("Biaya tenaga kerja", "Labor cost")}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.companyId ?? "total"} className={r.companyId ? "" : "total-row"}>
                    <td>{r.companyId ? r.company : <strong>{l("Total grup", "Group total")}</strong>}</td>
                    <td>{nf(r.startHeadcount)}</td>
                    <td>{nf(r.headcount)}</td>
                    <td>{nf(r.hires)}</td>
                    <td>{nf(r.leavers)}</td>
                    <td>{pct(r.turnover)}</td>
                    <td>{pct(r.voluntaryTurnover)}</td>
                    <td>
                      {nf(r.averageTenure)} {l("thn", "yrs")}
                    </td>
                    <td>{r.averageAge === null ? "—" : `${nf(r.averageAge)} ${l("thn", "yrs")}`}</td>
                    <td>
                      {nf(r.male)} / {nf(r.female)}
                    </td>
                    <td>{r.laborCost === null ? "—" : money(r.laborCost, locale)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="muted">
            {l(
              "Total grup dihitung dari gabungan karyawan (bukan rata-rata dari rata-rata). Biaya tenaga kerja = gross slip gaji yang sudah diposting; “—” bila Anda tidak punya hak payroll di perusahaan itu.",
              "The group total is computed from all employees combined (not an average of averages). Labor cost = gross of posted payslips; “—” where you have no payroll rights.",
            )}
          </p>
          <h3>{l("Headcount akhir bulan — total grup", "Month-end headcount — group total")}</h3>
          <BarChart
            ariaLabel={l("Headcount grup per bulan", "Group headcount by month")}
            labels={locale === "id" ? MONTHS_ID : MONTHS_EN}
            series={[
              {
                key: "hc",
                label: l("Karyawan", "Employees"),
                slot: 1,
                values: data.total.months.map((v) => v ?? 0),
              },
            ]}
          />
          {data.companies.length > 1 && (
            <div className="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th>{l("Perusahaan", "Company")}</th>
                    {(locale === "id" ? MONTHS_ID : MONTHS_EN).map((m) => (
                      <th key={m}>{m}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {data.companies.map((r) => (
                    <tr key={r.companyId}>
                      <td>{r.company}</td>
                      {r.months.map((v, i) => (
                        <td key={i}>{v === null ? "—" : nf(v)}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </section>
  );
}
