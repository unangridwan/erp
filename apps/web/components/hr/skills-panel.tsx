"use client";

import { SKILL_LEVEL_LABEL, SKILL_LEVELS } from "@erp/shared";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { useOptions } from "../accounting/use-options";
import { api, ApiError } from "../../lib/api";
import { formatDate } from "../../lib/format";
import { useI18n } from "../../lib/i18n";

export interface SkillOption {
  id: string;
  name: string;
  category: string | null;
  active: boolean;
}

type Status = "met" | "partial" | "missing";

interface Profile {
  employeeId: string;
  jobName: string | null;
  match: number | null;
  required: {
    skillId: string;
    name: string;
    required: number;
    level: number | null;
    source: "manual" | "training" | null;
    assessedDate: string | null;
    status: Status;
  }[];
  extra: {
    skillId: string;
    name: string;
    level: number;
    source: "manual" | "training";
    assessedDate: string;
  }[];
  trainings: {
    id: string;
    name: string;
    dateStart: string;
    dateEnd: string;
    skills: string[];
    enrolled: boolean;
  }[];
}

export const STATUS_PILL: Record<Status, [string, string, string]> = {
  met: ["Memenuhi", "Met", "ok"],
  partial: ["Kurang", "Below", "warn"],
  missing: ["Belum", "Missing", "bad"],
};

const errorText = (e: unknown) =>
  e instanceof ApiError
    ? (Object.values(e.fieldErrors)[0] ?? e.message)
    : e instanceof Error
      ? e.message
      : String(e);

export function useSkillLevelLabel() {
  const { locale } = useI18n();
  return (n: number) => `${n} · ${SKILL_LEVEL_LABEL[n]?.[locale === "en" ? "en" : "id"] ?? ""}`;
}

/** Pilihan tingkat kompetensi 1–5 (kosong = belum dinilai / hapus). */
export function SkillLevelSelect(props: {
  value: number | null;
  onChange: (v: number | null) => void;
  label: string;
  allowEmpty?: boolean;
}) {
  const { l } = useI18n();
  const label = useSkillLevelLabel();
  return (
    <select
      aria-label={props.label}
      value={props.value ?? ""}
      onChange={(e) => props.onChange(e.target.value ? Number(e.target.value) : null)}
    >
      {props.allowEmpty !== false && <option value="">{l("— belum —", "— none —")}</option>}
      {SKILL_LEVELS.map((n) => (
        <option key={n} value={n}>
          {label(n)}
        </option>
      ))}
    </select>
  );
}

function SuggestedTrainings({ trainings }: { trainings: Profile["trainings"] }) {
  const { l, locale } = useI18n();
  if (!trainings.length) return null;
  return (
    <div>
      <h3>{l("Pelatihan yang disarankan", "Suggested trainings")}</h3>
      <ul className="plain-list">
        {trainings.map((t) => (
          <li key={t.id}>
            <strong>{t.name}</strong>{" "}
            <small className="muted">
              {formatDate(t.dateStart, locale)} – {formatDate(t.dateEnd, locale)} · {t.skills.join(", ")}
            </small>
            {t.enrolled && <span className="pill ok"> {l("terdaftar", "enrolled")}</span>}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Kompetensi karyawan vs kebutuhan jabatannya; HR (hr.write) bisa menilai tingkatnya. */
export function EmployeeSkillsPanel({ employeeId, manage }: { employeeId: string; manage: boolean }) {
  const { l, locale } = useI18n();
  const levelLabel = useSkillLevelLabel();
  const [p, setP] = useState<Profile | null>(null);
  const [edits, setEdits] = useState<Record<string, number | null>>({});
  const [adding, setAdding] = useState("");
  const [error, setError] = useState<string | null>(null);
  const catalog = useOptions<SkillOption>(manage ? "/skills" : null);
  const load = useCallback(
    () =>
      api<Profile>(`/employees/${employeeId}/skills`).then(
        (r) => {
          setP(r);
          setEdits({});
        },
        () => setP(null),
      ),
    [employeeId],
  );
  useEffect(() => {
    void load();
  }, [load]);
  if (!p) return null;
  const dirty = Object.keys(edits).length > 0;
  const shown = new Set([...p.required.map((r) => r.skillId), ...p.extra.map((r) => r.skillId)]);
  const addable = catalog.filter((s) => s.active && !shown.has(s.id) && !(s.id in edits));
  const value = (id: string, current: number | null) => (id in edits ? edits[id]! : current);
  const save = async () => {
    setError(null);
    try {
      const r = await api<Profile>(`/employees/${employeeId}/skills`, {
        method: "PUT",
        body: { skills: Object.entries(edits).map(([skillId, level]) => ({ skillId, level })) },
      });
      setP(r);
      setEdits({});
    } catch (e) {
      setError(errorText(e));
    }
  };
  const levelCell = (id: string, current: number | null, name: string) =>
    manage ? (
      <SkillLevelSelect
        label={l(`Tingkat ${name}`, `${name} level`)}
        value={value(id, current)}
        onChange={(v) => setEdits((e) => ({ ...e, [id]: v }))}
      />
    ) : current ? (
      levelLabel(current)
    ) : (
      "—"
    );
  const newRows = Object.keys(edits).filter((id) => !shown.has(id));
  return (
    <section className="panel">
      <header className="toolbar">
        <h2>{l("Kompetensi", "Competencies")}</h2>
        {p.match != null && (
          <span className={`pill ${p.match >= 100 ? "ok" : p.match >= 60 ? "warn" : "bad"}`}>
            {l(`Cocok ${p.match}%`, `${p.match}% match`)}
          </span>
        )}
      </header>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {!p.jobName ? (
        <p className="muted">{l("Karyawan belum punya jabatan.", "The employee has no job position.")}</p>
      ) : p.required.length === 0 ? (
        <p className="muted">
          {l(
            `Jabatan ${p.jobName} belum punya kebutuhan kompetensi. `,
            `${p.jobName} has no competency requirements. `,
          )}
          <Link href="/hr/skills?tab=jobs">{l("Atur kebutuhan", "Set requirements")}</Link>
        </p>
      ) : null}
      {(p.required.length > 0 || p.extra.length > 0 || newRows.length > 0) && (
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>{l("Kompetensi", "Competency")}</th>
                <th>{l("Dibutuhkan", "Required")}</th>
                <th>{l("Tingkat", "Level")}</th>
                <th>{l("Status", "Status")}</th>
              </tr>
            </thead>
            <tbody>
              {p.required.map((r) => (
                <tr key={r.skillId}>
                  <td>
                    {r.name}
                    {r.assessedDate && (
                      <small className="muted">
                        {" "}
                        · {r.source === "training"
                          ? l("pelatihan", "training")
                          : l("dinilai", "assessed")}{" "}
                        {formatDate(r.assessedDate, locale)}
                      </small>
                    )}
                  </td>
                  <td>{levelLabel(r.required)}</td>
                  <td>{levelCell(r.skillId, r.level, r.name)}</td>
                  <td>
                    <span className={`pill ${STATUS_PILL[r.status][2]}`}>
                      {l(STATUS_PILL[r.status][0], STATUS_PILL[r.status][1])}
                    </span>
                  </td>
                </tr>
              ))}
              {p.extra.map((r) => (
                <tr key={r.skillId}>
                  <td>
                    {r.name}{" "}
                    <small className="muted">
                      · {l("tambahan", "additional")} · {formatDate(r.assessedDate, locale)}
                    </small>
                  </td>
                  <td>—</td>
                  <td>{levelCell(r.skillId, r.level, r.name)}</td>
                  <td />
                </tr>
              ))}
              {newRows.map((id) => {
                const name = catalog.find((s) => s.id === id)?.name ?? "";
                return (
                  <tr key={id}>
                    <td>{name}</td>
                    <td>—</td>
                    <td>{levelCell(id, null, name)}</td>
                    <td />
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {manage && (
        <div className="inline-panel">
          {addable.length > 0 && (
            <label className="field">
              <span>{l("Tambah kompetensi lain", "Add another competency")}</span>
              <select
                value={adding}
                onChange={(e) => {
                  setAdding("");
                  if (e.target.value) setEdits((x) => ({ ...x, [e.target.value]: 1 }));
                }}
              >
                <option value="">{l("— pilih —", "— choose —")}</option>
                {addable.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          {dirty && (
            <>
              <button type="button" className="primary" onClick={() => void save()}>
                {l("Simpan penilaian", "Save assessment")}
              </button>
              <button type="button" className="link" onClick={() => setEdits({})}>
                {l("Batal", "Cancel")}
              </button>
            </>
          )}
        </div>
      )}
      <SuggestedTrainings trainings={p.trainings} />
    </section>
  );
}

/** Portal: kompetensi saya, kesenjangan terhadap jabatan, dan pelatihan yang disarankan. */
export function MySkills() {
  const { l } = useI18n();
  const levelLabel = useSkillLevelLabel();
  const [p, setP] = useState<Profile | null>(null);
  useEffect(() => {
    api<Profile>("/me/skills").then(setP, () => setP(null));
  }, []);
  if (!p || (p.required.length === 0 && p.extra.length === 0)) return null;
  return (
    <section className="panel">
      <header className="toolbar">
        <h2>{l("Kompetensi saya", "My competencies")}</h2>
        {p.match != null && (
          <span className={`pill ${p.match >= 100 ? "ok" : p.match >= 60 ? "warn" : "bad"}`}>
            {l(`Cocok ${p.match}% dengan ${p.jobName}`, `${p.match}% match for ${p.jobName}`)}
          </span>
        )}
      </header>
      <ul className="plain-list">
        {p.required.map((r) => (
          <li key={r.skillId}>
            {r.name}: {r.level ? levelLabel(r.level) : l("belum dinilai", "not assessed")}{" "}
            <small className="muted">
              ({l("dibutuhkan", "required")} {r.required})
            </small>{" "}
            <span className={`pill ${STATUS_PILL[r.status][2]}`}>
              {l(STATUS_PILL[r.status][0], STATUS_PILL[r.status][1])}
            </span>
          </li>
        ))}
        {p.extra.map((r) => (
          <li key={r.skillId}>
            {r.name}: {levelLabel(r.level)}
          </li>
        ))}
      </ul>
      <SuggestedTrainings trainings={p.trainings} />
    </section>
  );
}

interface TrainingSkill {
  skillId: string;
  name: string;
  level: number;
}

/**
 * Kompetensi yang diajarkan pelatihan (peserta lulus naik ke tingkatnya) dan saran peserta: karyawan yang jabatannya
 * membutuhkan kompetensi itu tetapi tingkatnya masih kurang.
 */
export function TrainingSkillsPanel({
  training,
  manage,
  onChanged,
}: {
  training: { id: string; skills: TrainingSkill[]; participants?: unknown };
  manage: boolean;
  onChanged: () => void;
}) {
  const { l } = useI18n();
  const levelLabel = useSkillLevelLabel();
  const catalog = useOptions<SkillOption>(manage ? "/skills" : null);
  const [rows, setRows] = useState<{ skillId: string; level: number }[] | null>(null);
  const [suggest, setSuggest] = useState<
    { employeeId: string; name: string; jobName: string | null; gaps: string[] }[] | null
  >(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const run = async (fn: () => Promise<unknown>) => {
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(errorText(e));
    }
  };
  const loadSuggestions = () =>
    run(async () => {
      const r = await api<NonNullable<typeof suggest>>(`/trainings/${training.id}/suggestions`);
      setSuggest(r);
      setPicked(new Set(r.map((s) => s.employeeId)));
    });
  return (
    <section className="panel">
      <header className="toolbar">
        <h2>{l("Kompetensi yang diajarkan", "Competencies taught")}</h2>
        {manage && rows == null && (
          <button
            type="button"
            onClick={() => setRows(training.skills.map((s) => ({ skillId: s.skillId, level: s.level })))}
          >
            {l("Ubah", "Edit")}
          </button>
        )}
      </header>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {rows == null ? (
        training.skills.length ? (
          <p>
            {training.skills.map((s) => `${s.name} → ${levelLabel(s.level)}`).join(" · ")}
            <br />
            <small className="muted">
              {l(
                "Peserta yang lulus otomatis naik ke tingkat ini (tidak pernah diturunkan).",
                "Participants who complete it are raised to this level (never lowered).",
              )}
            </small>
          </p>
        ) : (
          <p className="muted">
            {l("Belum ada kompetensi yang ditautkan.", "No competencies linked yet.")}{" "}
            {manage && catalog.length === 0 && (
              <Link href="/hr/skills?tab=catalog">
                {l("Buat katalog kompetensi", "Create the competency catalog")}
              </Link>
            )}
          </p>
        )
      ) : (
        <div className="stack">
          {rows.map((r, i) => (
            <div key={i} className="inline-panel">
              <select
                aria-label={l("Kompetensi", "Competency")}
                value={r.skillId}
                onChange={(e) =>
                  setRows(rows.map((x, j) => (j === i ? { ...x, skillId: e.target.value } : x)))
                }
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
                label={l("Tingkat", "Level")}
                allowEmpty={false}
                value={r.level}
                onChange={(v) => setRows(rows.map((x, j) => (j === i ? { ...x, level: v ?? 1 } : x)))}
              />
              <button type="button" className="link" onClick={() => setRows(rows.filter((_, j) => j !== i))}>
                {l("Hapus", "Remove")}
              </button>
            </div>
          ))}
          <div className="inline-panel">
            <button type="button" onClick={() => setRows([...rows, { skillId: "", level: 3 }])}>
              {l("+ Kompetensi", "+ Competency")}
            </button>
            <button
              type="button"
              className="primary"
              onClick={() =>
                void run(async () => {
                  const { id: _id, skills: _s, participants: _p, ...fields } = training;
                  await api(`/trainings/${training.id}`, {
                    method: "PUT",
                    body: { ...fields, skills: rows.filter((r) => r.skillId) },
                  });
                  setRows(null);
                  setSuggest(null);
                  onChanged();
                })
              }
            >
              {l("Simpan", "Save")}
            </button>
            <button type="button" className="link" onClick={() => setRows(null)}>
              {l("Batal", "Cancel")}
            </button>
          </div>
        </div>
      )}
      {manage && training.skills.length > 0 && rows == null && (
        <div className="stack">
          {suggest == null ? (
            <div>
              <button type="button" onClick={() => void loadSuggestions()}>
                {l("Sarankan peserta", "Suggest participants")}
              </button>
            </div>
          ) : suggest.length === 0 ? (
            <p className="muted">
              {l(
                "Tidak ada karyawan lain dengan kesenjangan pada kompetensi ini.",
                "No other employees have gaps in these competencies.",
              )}
            </p>
          ) : (
            <>
              <div className="table-scroll">
                <table>
                  <thead>
                    <tr>
                      <th />
                      <th>{l("Karyawan", "Employee")}</th>
                      <th>{l("Kesenjangan (tingkat/dibutuhkan)", "Gap (level/required)")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {suggest.map((s) => (
                      <tr key={s.employeeId}>
                        <td>
                          <input
                            type="checkbox"
                            aria-label={s.name}
                            checked={picked.has(s.employeeId)}
                            onChange={(e) => {
                              const next = new Set(picked);
                              if (e.target.checked) next.add(s.employeeId);
                              else next.delete(s.employeeId);
                              setPicked(next);
                            }}
                          />
                        </td>
                        <td>
                          {s.name} {s.jobName && <small className="muted">{s.jobName}</small>}
                        </td>
                        <td>{s.gaps.join(", ")}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="inline-panel">
                <button
                  type="button"
                  className="primary"
                  disabled={picked.size === 0}
                  onClick={() =>
                    void run(async () => {
                      await api(`/trainings/${training.id}/participants`, {
                        method: "POST",
                        body: { employeeIds: [...picked] },
                      });
                      setSuggest(null);
                      onChanged();
                    })
                  }
                >
                  {l(`Daftarkan ${picked.size} karyawan`, `Enroll ${picked.size} employees`)}
                </button>
                <button type="button" className="link" onClick={() => setSuggest(null)}>
                  {l("Tutup", "Close")}
                </button>
              </div>
            </>
          )}
        </div>
      )}
    </section>
  );
}
