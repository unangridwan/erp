"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { api } from "../../lib/api";
import { formatDate } from "../../lib/format";
import { useI18n } from "../../lib/i18n";
import { RefSelect } from "../ref-select";
import { errorText, todayIso } from "./common";

interface Stage {
  id: string;
  name: string;
  isDone: boolean;
  fold: boolean;
}
interface Task {
  id: string;
  name: string;
  stageId: string | null;
  assigneeId: string | null;
  assigneeName: string | null;
  priority: "low" | "normal" | "high" | "urgent";
  dateDeadline: string | null;
  estimateHours: string | null;
  hours: number;
  description: string | null;
}

const PRIORITY: Record<Task["priority"], [string, string]> = {
  low: ["Rendah", "Low"],
  normal: ["Normal", "Normal"],
  high: ["Tinggi", "High"],
  urgent: ["Mendesak", "Urgent"],
};

/** Kanban tugas proyek: seret kartu antar tahap, tambah cepat, ubah detail tugas. */
export function TaskBoard({ projectId, writable }: { projectId: string; writable: boolean }) {
  const { l, locale } = useI18n();
  const [stages, setStages] = useState<Stage[]>([]);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [drop, setDrop] = useState<string | null>(null);
  const [quick, setQuick] = useState<{ stageId: string; name: string } | null>(null);
  const [edit, setEdit] = useState<Task | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(
    () =>
      api<{ stages: Stage[]; tasks: Task[] }>(`/projects/${projectId}/tasks`).then(
        (r) => {
          setStages(r.stages);
          setTasks(r.tasks);
        },
        (e) => setError(errorText(e)),
      ),
    [projectId],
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
  const move = (id: string, stageId: string) =>
    run(() => api(`/project-tasks/${id}/move`, { method: "POST", body: { stageId } }));
  async function quickCreate(e: FormEvent) {
    e.preventDefault();
    if (!quick) return;
    await run(() =>
      api("/project-tasks", {
        method: "POST",
        body: { projectId, stageId: quick.stageId, name: quick.name },
      }),
    );
    setQuick(null);
  }
  const today = todayIso();
  return (
    <section className="stack">
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {edit && (
        <form
          className="panel inline-panel"
          onSubmit={(e) => {
            e.preventDefault();
            void run(async () => {
              await api(`/project-tasks/${edit.id}`, {
                method: "PATCH",
                body: {
                  name: edit.name,
                  assigneeId: edit.assigneeId || null,
                  priority: edit.priority,
                  dateDeadline: edit.dateDeadline || null,
                  estimateHours: edit.estimateHours || null,
                  description: edit.description || null,
                },
              });
              setEdit(null);
            });
          }}
        >
          <label className="field">
            <span>{l("Tugas *", "Task *")}</span>
            <input required value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} />
          </label>
          <label className="field">
            <span>{l("Penanggung jawab", "Assignee")}</span>
            <RefSelect
              name="assigneeId"
              resource="employees"
              display="name"
              value={edit.assigneeId ?? ""}
              onChange={(v) => setEdit({ ...edit, assigneeId: v })}
            />
          </label>
          <label className="field">
            <span>{l("Prioritas", "Priority")}</span>
            <select
              value={edit.priority}
              onChange={(e) => setEdit({ ...edit, priority: e.target.value as Task["priority"] })}
            >
              {Object.entries(PRIORITY).map(([k, [id, en]]) => (
                <option key={k} value={k}>
                  {l(id, en)}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>{l("Tenggat", "Deadline")}</span>
            <input
              type="date"
              value={edit.dateDeadline ?? ""}
              onChange={(e) => setEdit({ ...edit, dateDeadline: e.target.value })}
            />
          </label>
          <label className="field">
            <span>{l("Estimasi jam", "Estimate (h)")}</span>
            <input
              className="num"
              inputMode="decimal"
              value={edit.estimateHours ?? ""}
              onChange={(e) => setEdit({ ...edit, estimateHours: e.target.value })}
            />
          </label>
          <label className="field">
            <span>{l("Catatan", "Notes")}</span>
            <input
              value={edit.description ?? ""}
              onChange={(e) => setEdit({ ...edit, description: e.target.value })}
            />
          </label>
          <div className="form-actions">
            <button className="primary">{l("Simpan", "Save")}</button>
            <button
              type="button"
              className="link"
              onClick={() =>
                void run(async () => {
                  await api(`/project-tasks/${edit.id}`, { method: "DELETE" });
                  setEdit(null);
                })
              }
            >
              {l("Hapus", "Delete")}
            </button>
            <button type="button" className="link" onClick={() => setEdit(null)}>
              {l("Batal", "Cancel")}
            </button>
          </div>
        </form>
      )}
      <div className="kanban">
        {stages.map((stage) => {
          const cards = tasks.filter((t) => t.stageId === stage.id);
          return (
            <section
              key={stage.id}
              className={`kanban-col${drop === stage.id ? " drop" : ""}`}
              aria-label={stage.name}
              onDragOver={(e) => {
                if (!writable) return;
                e.preventDefault();
                setDrop(stage.id);
              }}
              onDragLeave={() => setDrop(null)}
              onDrop={(e) => {
                e.preventDefault();
                setDrop(null);
                const id = e.dataTransfer.getData("text/plain");
                if (id) void move(id, stage.id);
              }}
            >
              <header>
                <strong>{stage.name}</strong>
                <small>{cards.length}</small>
              </header>
              {writable &&
                (quick?.stageId === stage.id ? (
                  <form className="kanban-card" onSubmit={quickCreate}>
                    <input
                      autoFocus
                      required
                      placeholder={l("Nama tugas", "Task name")}
                      value={quick.name}
                      onChange={(e) => setQuick({ ...quick, name: e.target.value })}
                    />
                    <span>
                      <button className="primary">{l("Tambah", "Add")}</button>{" "}
                      <button type="button" className="link" onClick={() => setQuick(null)}>
                        {l("Batal", "Cancel")}
                      </button>
                    </span>
                  </form>
                ) : (
                  <button
                    type="button"
                    className="link"
                    onClick={() => setQuick({ stageId: stage.id, name: "" })}
                  >
                    + {l("Tambah tugas", "Add task")}
                  </button>
                ))}
              {cards.map((t) => (
                <article
                  key={t.id}
                  className="kanban-card"
                  draggable={writable}
                  onDragStart={(e) => e.dataTransfer.setData("text/plain", t.id)}
                >
                  <button
                    type="button"
                    className="link task-title"
                    disabled={!writable}
                    onClick={() => setEdit(t)}
                  >
                    {t.name}
                  </button>
                  <span className="meta">
                    <span>{t.assigneeName ?? l("Belum ditugaskan", "Unassigned")}</span>
                    {t.priority !== "normal" && (
                      <span className={t.priority === "urgent" || t.priority === "high" ? "overdue" : ""}>
                        {l(PRIORITY[t.priority][0], PRIORITY[t.priority][1])}
                      </span>
                    )}
                  </span>
                  <span className="meta">
                    <span>
                      {t.hours.toLocaleString(locale === "id" ? "id-ID" : "en-US")}
                      {t.estimateHours ? ` / ${Number(t.estimateHours)}` : ""} {l("jam", "h")}
                    </span>
                    {t.dateDeadline && (
                      <span className={!stage.isDone && t.dateDeadline < today ? "overdue" : ""}>
                        ⏰ {formatDate(t.dateDeadline, locale)}
                      </span>
                    )}
                  </span>
                  {writable && (
                    <select
                      className="task-move"
                      aria-label={l("Pindah ke tahap", "Move to stage")}
                      value={stage.id}
                      onChange={(e) => void move(t.id, e.target.value)}
                    >
                      {stages.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name}
                        </option>
                      ))}
                    </select>
                  )}
                </article>
              ))}
            </section>
          );
        })}
      </div>
    </section>
  );
}
