"use client";

import { useCallback, useEffect, useState } from "react";
import { errorText } from "../../../../components/project/common";
import { useMe } from "../../../../components/me-context";
import { api } from "../../../../lib/api";
import { useI18n } from "../../../../lib/i18n";
import { can } from "../../../../lib/resources";

interface Stage {
  id: string;
  name: string;
  sequence: number;
  isDone: boolean;
  fold: boolean;
}

/** Tahap kanban tugas proyek (per perusahaan). */
export default function ProjectStagesPage() {
  const { l } = useI18n();
  const me = useMe();
  const manage = can(me.permissions, "project.manage");
  const [rows, setRows] = useState<Stage[]>([]);
  const [form, setForm] = useState<{ id?: string; name: string; sequence: string; isDone: boolean } | null>(
    null,
  );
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
              setForm({ name: "", sequence: String((rows.at(-1)?.sequence ?? 0) + 10), isDone: false })
            }
          >
            {l("+ Tahap", "+ Stage")}
          </button>
        )}
      </header>
      <section className="panel stack">
        <p className="muted">
          {l(
            "Tahap dipakai kanban tugas semua proyek. Tahap bertanda Selesai menandai tugas selesai. Tahap bawaan dibuat otomatis saat proyek pertama dibuat.",
            "Stages are shared by all project task boards. A Done stage marks tasks as completed. Default stages are created with the first project.",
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
                const body = { name: form.name, sequence: Number(form.sequence) || 10, isDone: form.isDone };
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
              <input
                className="num"
                inputMode="numeric"
                value={form.sequence}
                onChange={(e) => setForm({ ...form, sequence: e.target.value })}
              />
            </label>
            <label className="check">
              <input
                type="checkbox"
                checked={form.isDone}
                onChange={(e) => setForm({ ...form, isDone: e.target.checked })}
              />{" "}
              {l("Tahap selesai", "Done stage")}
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
                  <th>{l("Selesai", "Done")}</th>
                  {manage && <th />}
                </tr>
              </thead>
              <tbody>
                {rows.map((s) => (
                  <tr key={s.id}>
                    <td>{s.sequence}</td>
                    <td>{s.name}</td>
                    <td>{s.isDone ? "✓" : ""}</td>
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
                              isDone: s.isDone,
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
