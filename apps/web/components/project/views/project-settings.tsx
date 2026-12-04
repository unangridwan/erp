"use client";

import {
  PROJECT_COLORS,
  PROJECT_FIELD_TYPE_LABEL,
  PROJECT_FIELD_TYPE_VALUES,
  STAGE_CATEGORY_LABEL,
  type ProjectFieldType,
} from "@erp/shared";
import { useEffect, useState } from "react";
import { api } from "../../../lib/api";
import { useI18n } from "../../../lib/i18n";
import { ask, toast } from "../../feedback";
import { errorText } from "../common";
import type { Field, Stage } from "./types";
import { useBoard } from "./use-board";

type StageRow = { id?: string; name: string; color: string; category: Stage["category"]; fold: boolean };
type FieldDraft = { id?: string; name: string; fieldType: ProjectFieldType; options: Field["options"] };

const slug = (s: string, used: Set<string>) => {
  const base =
    s
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_|_$/g, "")
      .slice(0, 30) || "opsi";
  let k = base;
  for (let i = 2; used.has(k); i++) k = `${base}_${i}`;
  return k;
};

function ColorPick({
  value,
  onChange,
  label,
}: {
  value: string;
  onChange: (c: string) => void;
  label: string;
}) {
  return (
    <span className="color-pick" role="radiogroup" aria-label={label}>
      {PROJECT_COLORS.map((c) => (
        <button
          key={c}
          type="button"
          role="radio"
          aria-checked={value === c}
          aria-label={c}
          className={value === c ? "on" : ""}
          style={{ background: c }}
          onClick={() => onChange(c)}
        />
      ))}
    </span>
  );
}

/** Pengaturan tugas proyek: status (warna/kategori/urutan) dan field kustom. */
export function ProjectSettings({ projectId }: { projectId: string }) {
  const { l } = useI18n();
  const { board, reload } = useBoard(projectId);
  const [rows, setRows] = useState<StageRow[] | null>(null);
  const [field, setField] = useState<FieldDraft | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (board)
      setRows(
        board.stages.map((s) => ({
          id: s.id,
          name: s.name,
          color: s.color,
          category: s.category,
          fold: s.fold,
        })),
      );
  }, [board]);

  if (!board || !rows) return <p className="muted">{l("Memuat…", "Loading…")}</p>;
  const edit = board.canEdit;
  const set = (i: number, patch: Partial<StageRow>) =>
    setRows(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const move = (i: number, d: number) => {
    const next = [...rows];
    const [r] = next.splice(i, 1);
    next.splice(i + d, 0, r!);
    setRows(next);
  };

  async function saveStages() {
    setBusy(true);
    try {
      await api(`/projects/${projectId}/stages`, { method: "PUT", body: { stages: rows } });
      toast.success(l("Status disimpan", "Statuses saved"));
      await reload();
    } catch (e) {
      toast.error(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  async function resetStages() {
    if (
      !(await ask({
        message: l(
          "Kembali memakai status bawaan perusahaan? Tugas dipindah ke status bawaan dengan kategori yang sama.",
          "Go back to the company default statuses? Tasks move to the default status of the same category.",
        ),
      }))
    )
      return;
    try {
      await api(`/projects/${projectId}/stages`, { method: "DELETE" });
      await reload();
    } catch (e) {
      toast.error(errorText(e));
    }
  }
  async function saveField() {
    if (!field) return;
    setBusy(true);
    try {
      const body = { name: field.name, fieldType: field.fieldType, options: field.options };
      if (field.id) await api(`/project-fields/${field.id}`, { method: "PUT", body });
      else await api(`/projects/${projectId}/fields`, { method: "POST", body });
      setField(null);
      await reload();
    } catch (e) {
      toast.error(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  async function removeField(f: Field) {
    if (
      !(await ask({
        message: l(
          `Hapus field "${f.name}" beserta nilainya di semua tugas?`,
          `Delete field "${f.name}" and its values on every task?`,
        ),
        danger: true,
      }))
    )
      return;
    try {
      await api(`/project-fields/${f.id}`, { method: "DELETE" });
      await reload();
    } catch (e) {
      toast.error(errorText(e));
    }
  }
  const choice = field && (field.fieldType === "select" || field.fieldType === "multi_select");

  return (
    <div className="project-settings">
      <section>
        <header className="toolbar">
          <h2>{l("Status tugas", "Task statuses")}</h2>
          <small className="muted">
            {board.customStages
              ? l("Status khusus proyek ini.", "Statuses specific to this project.")
              : l(
                  "Memakai status bawaan perusahaan; menyimpan akan membuat salinan khusus proyek ini.",
                  "Using the company default statuses; saving creates a copy for this project.",
                )}
          </small>
        </header>
        <ol className="stage-list">
          {rows.map((r, i) => (
            <li key={r.id ?? `n${i}`}>
              <span className="status-dot" style={{ background: r.color }} aria-hidden />
              <input
                aria-label={l("Nama status", "Status name")}
                value={r.name}
                disabled={!edit}
                onChange={(e) => set(i, { name: e.target.value })}
              />
              <select
                aria-label={l("Kategori", "Category")}
                value={r.category}
                disabled={!edit}
                onChange={(e) => set(i, { category: e.target.value as StageRow["category"] })}
              >
                {(Object.keys(STAGE_CATEGORY_LABEL) as StageRow["category"][]).map((c) => (
                  <option key={c} value={c}>
                    {l(...STAGE_CATEGORY_LABEL[c])}
                  </option>
                ))}
              </select>
              {edit && (
                <ColorPick
                  value={r.color}
                  label={l("Warna", "Color")}
                  onChange={(c) => set(i, { color: c })}
                />
              )}
              {edit && (
                <span className="row-actions">
                  <button
                    type="button"
                    className="link"
                    disabled={i === 0}
                    aria-label={l("Naik", "Up")}
                    onClick={() => move(i, -1)}
                  >
                    ↑
                  </button>
                  <button
                    type="button"
                    className="link"
                    disabled={i === rows.length - 1}
                    aria-label={l("Turun", "Down")}
                    onClick={() => move(i, 1)}
                  >
                    ↓
                  </button>
                  <button
                    type="button"
                    className="link danger"
                    disabled={rows.length <= 2}
                    aria-label={l(`Hapus status ${r.name}`, `Remove status ${r.name}`)}
                    onClick={() => setRows(rows.filter((_, j) => j !== i))}
                  >
                    ✕
                  </button>
                </span>
              )}
            </li>
          ))}
        </ol>
        {edit && (
          <div className="toolbar">
            <button
              type="button"
              onClick={() =>
                setRows([
                  ...rows,
                  {
                    name: l("Status baru", "New status"),
                    color: PROJECT_COLORS[1],
                    category: "active",
                    fold: false,
                  },
                ])
              }
            >
              ＋ {l("Status", "Status")}
            </button>
            <button type="button" className="primary" disabled={busy} onClick={() => void saveStages()}>
              {l("Simpan status", "Save statuses")}
            </button>
            {board.customStages && (
              <button type="button" className="link" onClick={() => void resetStages()}>
                {l("Pakai status bawaan", "Use default statuses")}
              </button>
            )}
          </div>
        )}
        <p className="muted small">
          {l(
            "Tugas di status yang dihapus dipindah ke status pertama dengan kategori yang sama.",
            "Tasks in a removed status move to the first status of the same category.",
          )}
        </p>
      </section>

      <section>
        <header className="toolbar">
          <h2>{l("Field kustom", "Custom fields")}</h2>
          {edit && (
            <button type="button" onClick={() => setField({ name: "", fieldType: "text", options: [] })}>
              ＋ {l("Field", "Field")}
            </button>
          )}
        </header>
        {board.fields.length === 0 && (
          <p className="muted">{l("Belum ada field kustom.", "No custom fields yet.")}</p>
        )}
        <ul className="field-list">
          {board.fields.map((f) => (
            <li key={f.id}>
              <strong>{f.name}</strong>{" "}
              <span className="muted">{l(...PROJECT_FIELD_TYPE_LABEL[f.fieldType])}</span>
              {f.options.length > 0 && (
                <span className="tags">
                  {f.options.map((o) => (
                    <span
                      key={o.id}
                      className="tag"
                      style={{ background: o.color ? `${o.color}22` : undefined, color: o.color }}
                    >
                      {o.label}
                    </span>
                  ))}
                </span>
              )}
              {edit && (
                <span className="row-actions">
                  <button type="button" className="link" onClick={() => setField({ ...f })}>
                    {l("Ubah", "Edit")}
                  </button>
                  <button type="button" className="link danger" onClick={() => void removeField(f)}>
                    {l("Hapus", "Delete")}
                  </button>
                </span>
              )}
            </li>
          ))}
        </ul>
        {field && (
          <form
            className="panel stack field-form"
            onSubmit={(e) => {
              e.preventDefault();
              void saveField();
            }}
          >
            <label className="field">
              <span>{l("Nama field", "Field name")}</span>
              <input
                autoFocus
                required
                value={field.name}
                onChange={(e) => setField({ ...field, name: e.target.value })}
              />
            </label>
            <label className="field">
              <span>{l("Jenis", "Type")}</span>
              <select
                value={field.fieldType}
                disabled={!!field.id}
                onChange={(e) => setField({ ...field, fieldType: e.target.value as ProjectFieldType })}
              >
                {PROJECT_FIELD_TYPE_VALUES.map((t) => (
                  <option key={t} value={t}>
                    {l(...PROJECT_FIELD_TYPE_LABEL[t])}
                  </option>
                ))}
              </select>
            </label>
            {choice && (
              <fieldset className="stack">
                <legend>{l("Pilihan", "Options")}</legend>
                {field.options.map((o, i) => (
                  <div key={o.id} className="toolbar">
                    <input
                      aria-label={l("Label pilihan", "Option label")}
                      value={o.label}
                      onChange={(e) =>
                        setField({
                          ...field,
                          options: field.options.map((x, j) =>
                            j === i ? { ...x, label: e.target.value } : x,
                          ),
                        })
                      }
                    />
                    <ColorPick
                      value={o.color ?? ""}
                      label={l("Warna pilihan", "Option color")}
                      onChange={(c) =>
                        setField({
                          ...field,
                          options: field.options.map((x, j) => (j === i ? { ...x, color: c } : x)),
                        })
                      }
                    />
                    <button
                      type="button"
                      className="link danger"
                      aria-label={l(`Hapus pilihan ${o.label}`, `Remove option ${o.label}`)}
                      onClick={() => setField({ ...field, options: field.options.filter((_, j) => j !== i) })}
                    >
                      ✕
                    </button>
                  </div>
                ))}
                <button
                  type="button"
                  className="link"
                  onClick={() => {
                    const label = l(
                      `Pilihan ${field.options.length + 1}`,
                      `Option ${field.options.length + 1}`,
                    );
                    const id = slug(label, new Set(field.options.map((o) => o.id)));
                    const color = PROJECT_COLORS[(field.options.length + 1) % PROJECT_COLORS.length];
                    setField({ ...field, options: [...field.options, { id, label, color }] });
                  }}
                >
                  ＋ {l("Pilihan", "Option")}
                </button>
              </fieldset>
            )}
            <div className="toolbar">
              <button type="button" onClick={() => setField(null)}>
                {l("Batal", "Cancel")}
              </button>
              <button type="submit" className="primary" disabled={busy || !field.name.trim()}>
                {l("Simpan field", "Save field")}
              </button>
            </div>
          </form>
        )}
      </section>
    </div>
  );
}
