"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { useOptions } from "../../../../components/accounting/use-options";
import {
  SkillLevelSelect,
  STATUS_PILL,
  useSkillLevelLabel,
  type SkillOption,
} from "../../../../components/hr/skills-panel";
import { useMe } from "../../../../components/me-context";
import { RefSelect } from "../../../../components/ref-select";
import { api, ApiError, latest } from "../../../../lib/api";
import { useI18n } from "../../../../lib/i18n";
import { can } from "../../../../lib/resources";

type Tab = "matrix" | "catalog" | "jobs";

interface Matrix {
  skills: {
    id: string;
    name: string;
    category: string | null;
    required: number;
    met: number;
    short: number;
  }[];
  employees: {
    id: string;
    name: string;
    employeeNumber: string;
    jobName: string | null;
    departmentName: string | null;
    match: number | null;
    gaps: number;
    cells: Record<
      string,
      { required: number | null; level: number | null; status: "met" | "partial" | "missing" | null }
    >;
  }[];
  truncated: boolean;
}

interface CatalogRow extends SkillOption {
  description: string | null;
  jobs: number;
  employees: number;
}

const errorText = (e: unknown) =>
  e instanceof ApiError
    ? (Object.values(e.fieldErrors)[0] ?? e.message)
    : e instanceof Error
      ? e.message
      : String(e);

/**
 * Matriks kompetensi: kebutuhan kompetensi per jabatan dibanding tingkat yang dimiliki karyawan, kesenjangannya, dan
 * katalog kompetensi.
 */
export default function SkillsPage() {
  const { l } = useI18n();
  const me = useMe();
  const manage = can(me.permissions, "hr.manage");
  const [tab, setTab] = useState<Tab>("matrix");
  useEffect(() => {
    const t = new URLSearchParams(window.location.search).get("tab");
    if (t === "catalog" || t === "jobs") setTab(t);
  }, []);
  const tabs: [Tab, string][] = [
    ["matrix", l("Matriks", "Matrix")],
    ["catalog", l("Katalog", "Catalog")],
    ["jobs", l("Kebutuhan jabatan", "Job requirements")],
  ];
  return (
    <>
      <header className="toolbar">
        <h1>{l("Matriks Kompetensi", "Skill Matrix")}</h1>
      </header>
      <p className="muted">
        {l(
          "Tetapkan kompetensi yang dibutuhkan tiap jabatan, nilai tingkat karyawan (1–5), lalu lihat kesenjangannya. Pelatihan yang mengajarkan kompetensi menaikkan tingkat peserta yang lulus.",
          "Set the competencies each job needs, assess employee levels (1–5), then see the gaps. Trainings that teach a competency raise the level of participants who complete them.",
        )}
      </p>
      <nav role="tablist" className="tabs" aria-label={l("Matriks kompetensi", "Skill matrix")}>
        {tabs.map(([key, label]) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={tab === key}
            className={tab === key ? "active" : ""}
            onClick={() => {
              setTab(key);
              window.history.replaceState(
                null,
                "",
                key === "matrix" ? "/hr/skills" : `/hr/skills?tab=${key}`,
              );
            }}
          >
            {label}
          </button>
        ))}
      </nav>
      {tab === "matrix" && <MatrixTab />}
      {tab === "catalog" && <CatalogTab manage={manage} />}
      {tab === "jobs" && <JobsTab manage={manage} />}
    </>
  );
}

function MatrixTab() {
  const { l } = useI18n();
  const [departmentId, setDepartmentId] = useState("");
  const [jobId, setJobId] = useState("");
  const [data, setData] = useState<Matrix | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const q = new URLSearchParams();
    if (departmentId) q.set("departmentId", departmentId);
    if (jobId) q.set("jobId", jobId);
    latest("hr/skills", api<Matrix>(`/skills/matrix?${q}`)).then(
      (d) => {
        setData(d);
        setError(null);
      },
      (e) => setError(errorText(e)),
    );
  }, [departmentId, jobId]);
  return (
    <section className="panel stack">
      <div className="inline-panel">
        <label className="field">
          <span>{l("Departemen", "Department")}</span>
          <RefSelect
            name="departmentId"
            resource="departments"
            display="name"
            value={departmentId}
            onChange={setDepartmentId}
          />
        </label>
        <label className="field">
          <span>{l("Jabatan", "Job position")}</span>
          <RefSelect name="jobId" resource="job-positions" display="name" value={jobId} onChange={setJobId} />
        </label>
      </div>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {data &&
        (data.skills.length === 0 ? (
          <p className="muted">
            {l(
              "Belum ada kebutuhan atau penilaian kompetensi untuk karyawan ini. Mulai dari tab Katalog dan Kebutuhan jabatan.",
              "No competency requirements or assessments for these employees yet. Start with the Catalog and Job requirements tabs.",
            )}
          </p>
        ) : (
          <>
            <p className="muted">
              <span className="pill ok">{l("Memenuhi", "Met")}</span>{" "}
              <span className="pill warn">{l("Kurang", "Below")}</span>{" "}
              <span className="pill bad">{l("Belum", "Missing")}</span>{" "}
              {l("· sel = tingkat/dibutuhkan", "· cell = level/required")}
            </p>
            <div className="table-scroll">
              <table className="skill-matrix">
                <thead>
                  <tr>
                    <th>{l("Karyawan", "Employee")}</th>
                    <th>{l("Cocok", "Match")}</th>
                    {data.skills.map((s) => (
                      <th key={s.id} title={s.category ?? undefined}>
                        {s.name}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {data.employees.map((e) => (
                    <tr key={e.id}>
                      <td>
                        <Link href={`/employees/${e.id}`}>{e.name}</Link>
                        <br />
                        <small className="muted">
                          {[e.jobName, e.departmentName].filter(Boolean).join(" · ")}
                        </small>
                      </td>
                      <td>{e.match == null ? "—" : `${e.match}%`}</td>
                      {data.skills.map((s) => {
                        const c = e.cells[s.id];
                        if (!c) return <td key={s.id} />;
                        return (
                          <td key={s.id}>
                            <span className={`pill ${c.status ? STATUS_PILL[c.status][2] : ""}`}>
                              {c.level ?? 0}
                              {c.required != null && `/${c.required}`}
                            </span>
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr>
                    <th colSpan={2}>{l("Memenuhi / dibutuhkan", "Met / required")}</th>
                    {data.skills.map((s) => (
                      <td key={s.id}>{s.required ? `${s.met}/${s.required}` : "—"}</td>
                    ))}
                  </tr>
                </tfoot>
              </table>
            </div>
            {data.truncated && (
              <p className="muted">
                {l("Hanya 500 karyawan pertama yang ditampilkan.", "Only the first 500 employees are shown.")}
              </p>
            )}
          </>
        ))}
    </section>
  );
}

function CatalogTab({ manage }: { manage: boolean }) {
  const { l } = useI18n();
  const [rows, setRows] = useState<CatalogRow[]>([]);
  const empty = { id: "", name: "", category: "", description: "", active: true };
  const [form, setForm] = useState<typeof empty | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(
    () => api<CatalogRow[]>("/skills").then(setRows, (e) => setError(errorText(e))),
    [],
  );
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
  return (
    <section className="panel stack">
      {manage && !form && (
        <div>
          <button type="button" className="primary" onClick={() => setForm(empty)}>
            {l("+ Kompetensi", "+ Competency")}
          </button>
        </div>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {form && (
        <form
          className="inline-panel"
          onSubmit={(e) => {
            e.preventDefault();
            void run(async () => {
              const body = {
                name: form.name,
                category: form.category || null,
                description: form.description || null,
                active: form.active,
              };
              await api(form.id ? `/skills/${form.id}` : "/skills", {
                method: form.id ? "PUT" : "POST",
                body,
              });
              setForm(null);
            });
          }}
        >
          <label className="field">
            <span>{l("Nama *", "Name *")}</span>
            <input required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
          </label>
          <label className="field">
            <span>{l("Kategori", "Category")}</span>
            <input
              value={form.category}
              placeholder={l("mis. Teknis, Manajerial", "e.g. Technical, Managerial")}
              onChange={(e) => setForm({ ...form, category: e.target.value })}
            />
          </label>
          <label className="field">
            <span>{l("Keterangan", "Description")}</span>
            <input
              value={form.description}
              onChange={(e) => setForm({ ...form, description: e.target.value })}
            />
          </label>
          <label className="check">
            <input
              type="checkbox"
              checked={form.active}
              onChange={(e) => setForm({ ...form, active: e.target.checked })}
            />{" "}
            {l("Aktif", "Active")}
          </label>
          <button className="primary">{l("Simpan", "Save")}</button>
          <button type="button" className="link" onClick={() => setForm(null)}>
            {l("Batal", "Cancel")}
          </button>
        </form>
      )}
      {rows.length === 0 ? (
        <p className="muted">{l("Katalog kompetensi masih kosong.", "The competency catalog is empty.")}</p>
      ) : (
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>{l("Kompetensi", "Competency")}</th>
                <th>{l("Kategori", "Category")}</th>
                <th>{l("Jabatan", "Jobs")}</th>
                <th>{l("Karyawan", "Employees")}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} className={r.active ? "" : "muted"}>
                  <td>
                    {r.name} {!r.active && <small>({l("nonaktif", "inactive")})</small>}
                    {r.description && (
                      <>
                        <br />
                        <small className="muted">{r.description}</small>
                      </>
                    )}
                  </td>
                  <td>{r.category ?? "—"}</td>
                  <td>{r.jobs}</td>
                  <td>{r.employees}</td>
                  <td>
                    {manage && (
                      <>
                        <button
                          type="button"
                          className="link"
                          onClick={() =>
                            setForm({
                              id: r.id,
                              name: r.name,
                              category: r.category ?? "",
                              description: r.description ?? "",
                              active: r.active,
                            })
                          }
                        >
                          {l("Ubah", "Edit")}
                        </button>
                        {r.jobs + r.employees === 0 && (
                          <button
                            type="button"
                            className="link"
                            onClick={() => void run(() => api(`/skills/${r.id}`, { method: "DELETE" }))}
                          >
                            {l("Hapus", "Delete")}
                          </button>
                        )}
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function JobsTab({ manage }: { manage: boolean }) {
  const { l } = useI18n();
  const levelLabel = useSkillLevelLabel();
  const catalog = useOptions<SkillOption>("/skills");
  const [jobId, setJobId] = useState("");
  const [rows, setRows] = useState<{ skillId: string; level: number }[] | null>(null);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setRows(null);
    setSaved(false);
    if (!jobId) return;
    api<{ skillId: string; requiredLevel: number }[]>(`/job-positions/${jobId}/skills`).then(
      (r) => setRows(r.map((x) => ({ skillId: x.skillId, level: x.requiredLevel }))),
      (e) => setError(errorText(e)),
    );
  }, [jobId]);
  const name = (id: string) => catalog.find((s) => s.id === id)?.name ?? "";
  return (
    <section className="panel stack">
      <label className="field">
        <span>{l("Jabatan", "Job position")}</span>
        <RefSelect name="jobId" resource="job-positions" display="name" value={jobId} onChange={setJobId} />
      </label>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {rows &&
        (manage ? (
          <>
            {rows.map((r, i) => (
              <div key={i} className="inline-panel">
                <select
                  aria-label={l("Kompetensi", "Competency")}
                  value={r.skillId}
                  onChange={(e) => {
                    setSaved(false);
                    setRows(rows.map((x, j) => (j === i ? { ...x, skillId: e.target.value } : x)));
                  }}
                >
                  <option value="">{l("— pilih —", "— choose —")}</option>
                  {catalog
                    .filter((s) => s.active || s.id === r.skillId)
                    .map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                </select>
                <SkillLevelSelect
                  label={l("Tingkat dibutuhkan", "Required level")}
                  allowEmpty={false}
                  value={r.level}
                  onChange={(v) => {
                    setSaved(false);
                    setRows(rows.map((x, j) => (j === i ? { ...x, level: v ?? 1 } : x)));
                  }}
                />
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
              </div>
            ))}
            {catalog.length === 0 && (
              <p className="muted">
                {l("Isi katalog kompetensi dulu.", "Fill the competency catalog first.")}
              </p>
            )}
            <div className="inline-panel">
              <button type="button" onClick={() => setRows([...rows, { skillId: "", level: 3 }])}>
                {l("+ Kompetensi", "+ Competency")}
              </button>
              <button
                type="button"
                className="primary"
                onClick={async () => {
                  setError(null);
                  try {
                    const r = await api<{ skillId: string; requiredLevel: number }[]>(
                      `/job-positions/${jobId}/skills`,
                      {
                        method: "PUT",
                        body: { skills: rows.filter((x) => x.skillId) },
                      },
                    );
                    setRows(r.map((x) => ({ skillId: x.skillId, level: x.requiredLevel })));
                    setSaved(true);
                  } catch (e) {
                    setError(errorText(e));
                  }
                }}
              >
                {l("Simpan kebutuhan", "Save requirements")}
              </button>
              {saved && <span className="muted">{l("Tersimpan.", "Saved.")}</span>}
            </div>
          </>
        ) : rows.length === 0 ? (
          <p className="muted">{l("Belum ada kebutuhan kompetensi.", "No competency requirements yet.")}</p>
        ) : (
          <ul className="plain-list">
            {rows.map((r) => (
              <li key={r.skillId}>
                {name(r.skillId)}: {levelLabel(r.level)}
              </li>
            ))}
          </ul>
        ))}
    </section>
  );
}
