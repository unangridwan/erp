"use client";

import { PROJECT_COLORS, STAGE_CATEGORY_LABEL } from "@erp/shared";
import { useCallback, useEffect, useState } from "react";
import { errorText } from "../../../../components/project/common";
import { useMe } from "../../../../components/me-context";
import { api } from "../../../../lib/api";
import { useI18n } from "../../../../lib/i18n";
import { can } from "../../../../lib/resources";
import { NumberInput } from "../../../../components/number-input";

interface Stage {
  id: string;
  name: string;
  sequence: number;
  isDone: boolean;
  fold: boolean;
  color: string;
  category: Category;
}
type Category = "todo" | "active" | "done";
const CATEGORIES: Category[] = ["todo", "active", "done"];

/** Tahap kanban tugas proyek (per perusahaan). */
export default function ProjectStagesPage() {
  const { l } = useI18n();
  const me = useMe();
  const manage = can(me.permissions, "project.manage");
  const [rows, setRows] = useState<Stage[]>([]);
  const [form, setForm] = useState<{
    id?: string;
    name: string;
    sequence: string;
    category: Category;
    color: string;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(
    () =>
      api<{ items: Stage[] } | Stage[]>("/project-stages?limit=200").then(
        (r) => setRows(Array.isArray(r) ? r : r.items),
        (e) => setError(errorText(e)),
      ),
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
    <>
      <header className="toolbar">
        <h1>{l("Tahap Tugas Proyek", "Project Task Stages")}</h1>
        {manage && !form && (
          <button
            type="button"
            className="primary"
            onClick={() =>
              setForm({
                name: "",
                sequence: String((rows.at(-1)?.sequence ?? 0) + 10),
                category: "active",
                color: PROJECT_COLORS[1],
              })
            }
          >
            {l("+ Tahap", "+ Stage")}
          </button>
        )}
      </header>
      <section className="panel stack">
        <p className="muted">
          {l(
            "Status bawaan untuk tugas semua proyek. Kategori Selesai menandai tugas selesai. Proyek bisa memakai status sendiri lewat tab Pengaturan tugas.",
            "Default statuses for every project. The Done category marks tasks as completed. A project can use its own statuses from its Task settings tab.",
          )}
        </p>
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
                  sequence: Number(form.sequence) || 10,
                  category: form.category,
                  isDone: form.category === "done",
                  color: form.color,
                };
                await api(form.id ? `/project-stages/${form.id}` : "/project-stages", {
                  method: form.id ? "PATCH" : "POST",
                  body,
                });
                setForm(null);
              });
            }}
          >
            <label className="field">
              <span>{l("Nama *", "Name *")}</span>
              <input
                required
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
              />
            </label>
            <label className="field">
              <span>{l("Urutan", "Sequence")}</span>
              <NumberInput
                className="num"
                inputMode="numeric"
                value={form.sequence}
                onChange={(e) => setForm({ ...form, sequence: e.target.value })}
              />
            </label>
            <label className="field">
              <span>{l("Kategori", "Category")}</span>
              <select
                value={form.category}
                onChange={(e) => setForm({ ...form, category: e.target.value as Category })}
              >
                {CATEGORIES.map((c) => (
                  <option key={c} value={c}>
                    {l(...STAGE_CATEGORY_LABEL[c])}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>
                {l("Warna", "Color")}{" "}
                <span className="status-dot" style={{ background: form.color }} aria-hidden />
              </span>
              <select value={form.color} onChange={(e) => setForm({ ...form, color: e.target.value })}>
                {PROJECT_COLORS.map((c) => (
                  <option key={c} value={c} style={{ color: c }}>
                    ● {c}
                  </option>
                ))}
              </select>
            </label>
            <button className="primary">{l("Simpan", "Save")}</button>
            <button type="button" className="link" onClick={() => setForm(null)}>
              {l("Batal", "Cancel")}
            </button>
          </form>
        )}
        {rows.length === 0 ? (
          <p className="muted">{l("Belum ada tahap.", "No stages yet.")}</p>
        ) : (
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>{l("Urutan", "Sequence")}</th>
                  <th>{l("Tahap", "Stage")}</th>
                  <th>{l("Kategori", "Category")}</th>
                  {manage && <th />}
                </tr>
              </thead>
              <tbody>
                {rows.map((s) => (
                  <tr key={s.id}>
                    <td>{s.sequence}</td>
                    <td>
                      <span className="status-dot" style={{ background: s.color }} aria-hidden /> {s.name}
                    </td>
                    <td>{l(...STAGE_CATEGORY_LABEL[s.category ?? (s.isDone ? "done" : "active")])}</td>
                    {manage && (
                      <td>
                        <button
                          type="button"
                          className="link"
                          onClick={() =>
                            setForm({
                              id: s.id,
                              name: s.name,
                              sequence: String(s.sequence),
                              category: s.category ?? (s.isDone ? "done" : "active"),
                              color: s.color ?? PROJECT_COLORS[1],
                            })
                          }
                        >
                          {l("Ubah", "Edit")}
                        </button>{" "}
                        <button
                          type="button"
                          className="link"
                          onClick={() => void run(() => api(`/project-stages/${s.id}`, { method: "DELETE" }))}
                        >
                          {l("Hapus", "Delete")}
                        </button>
                      </td>
                    )}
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
