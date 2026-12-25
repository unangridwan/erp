"use client";

import {
  MY_TASK_BUCKETS,
  MY_TASK_BUCKET_LABEL,
  TASK_PRIORITY_LABEL,
  describeRecurrence,
  type MyTaskBucket,
  type Recurrence,
} from "@erp/shared";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { toast } from "../../../../components/feedback";
import { errorText } from "../../../../components/project/common";
import { CalendarView } from "../../../../components/project/views/calendar-view";
import { TimerButton } from "../../../../components/project/timer";
import { api, latest } from "../../../../lib/api";
import { formatDate } from "../../../../lib/format";
import { useI18n } from "../../../../lib/i18n";

interface MyTask {
  id: string;
  name: string;
  projectId: string;
  projectCode: string;
  projectName: string;
  priority: keyof typeof TASK_PRIORITY_LABEL;
  dateStart: string | null;
  dateDeadline: string | null;
  done: boolean;
  mine: boolean;
  /** Boleh mengubah tanggal (project.write + editor di proyeknya). */
  canEdit: boolean;
  bucket: MyTaskBucket;
  stage: { name: string; color: string } | null;
  checklistTotal: number;
  checklistDone: number;
  blocked: boolean;
  recurrence: Recurrence | null;
}
interface Data {
  today: string;
  employeeId: string | null;
  projects: { id: string; code: string; name: string }[];
  checklist: { id: string; taskId: string; name: string; done: boolean }[];
  tasks: MyTask[];
}

const VIEW_KEY = "erp.myTasksView";
type View = "list" | "calendar";

/** Tugas Saya: semua tugas lintas proyek yang saya pegang (atau punya butir checklist untuk saya). */
export default function MyTasksPage() {
  const { l, locale } = useI18n();
  const lang = locale === "id" ? 0 : 1;
  const router = useRouter();
  const [view, setView] = useState<View>("list");
  const [showDone, setShowDone] = useState(false);
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [projectId, setProjectId] = useState("");
  const [due, setDue] = useState("");
  const [folded, setFolded] = useState<Set<string>>(new Set());

  // Tampilan terakhir diingat; tautan ?view=calendar mengalahkannya.
  useEffect(() => {
    const q = new URLSearchParams(window.location.search).get("view");
    let saved: string | null = null;
    try {
      saved = localStorage.getItem(VIEW_KEY);
    } catch {
      // Penyimpanan tidak tersedia: mulai dari daftar.
    }
    if ((q ?? saved) === "calendar") setView("calendar");
  }, []);
  const pickView = (v: View) => {
    setView(v);
    const u = new URL(window.location.href);
    u.search = v === "calendar" ? "?view=calendar" : "";
    window.history.replaceState(null, "", u.toString());
    try {
      localStorage.setItem(VIEW_KEY, v);
    } catch {
      // diabaikan
    }
  };

  const load = useCallback(
    () =>
      latest("me/tasks", api<Data>(`/me/tasks${showDone ? "?done=1" : ""}`)).then(
        (d) => {
          setData(d);
          setError(null);
          setProjectId((p) => p || d.projects[0]?.id || "");
        },
        (e) => setError(errorText(e)),
      ),
    [showDone],
  );
  useEffect(() => {
    void load();
  }, [load]);

  const groups = useMemo(() => {
    const m = new Map<string, MyTask[]>();
    for (const t of data?.tasks ?? []) {
      const k = t.done ? "done" : t.bucket;
      m.set(k, [...(m.get(k) ?? []), t]);
    }
    return m;
  }, [data]);

  const run = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
      await load();
    } catch (e) {
      toast.error(errorText(e));
    }
  };

  const add = (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !projectId) return;
    void run(() =>
      api("/me/tasks", {
        method: "POST",
        body: { projectId, name: name.trim(), dateDeadline: due || null },
      }),
    ).then(() => {
      setName("");
      setDue("");
    });
  };

  const sections: [string, string][] = [
    ...MY_TASK_BUCKETS.map((b) => [b, MY_TASK_BUCKET_LABEL[b][lang]] as [string, string]),
    ["done", l("Selesai (7 hari terakhir)", "Done (last 7 days)")],
  ];

  return (
    <>
      <header className="toolbar">
        <h1>{l("Tugas Saya", "My Tasks")}</h1>
        <span className="seg" role="group" aria-label={l("Tampilan", "View")}>
          {(
            [
              ["list", l("Daftar", "List")],
              ["calendar", l("Kalender", "Calendar")],
            ] as const
          ).map(([k, label]) => (
            <button
              key={k}
              type="button"
              className={view === k ? "active" : ""}
              aria-pressed={view === k}
              onClick={() => pickView(k)}
            >
              {label}
            </button>
          ))}
        </span>
        <label className="check">
          <input type="checkbox" checked={showDone} onChange={(e) => setShowDone(e.target.checked)} />{" "}
          {l("Tampilkan yang selesai", "Show completed")}
        </label>
        <Link href="/me/work">{l("Pekerjaan Saya", "My Work")}</Link>
      </header>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {data && !data.employeeId && (
        <p className="muted">
          {l(
            "Akun Anda belum terhubung dengan data karyawan di perusahaan ini.",
            "Your account is not linked to an employee in this company.",
          )}
        </p>
      )}
      {data?.employeeId && (
        <section className="panel stack">
          {data.projects.length > 0 && (
            <form className="my-task-add" onSubmit={add}>
              <input
                aria-label={l("Tugas baru", "New task")}
                placeholder={l("+ Tambah tugas untuk saya…", "+ Add a task for me…")}
                value={name}
                onChange={(e) => setName(e.target.value)}
                maxLength={300}
              />
              <select
                aria-label={l("Proyek", "Project")}
                value={projectId}
                onChange={(e) => setProjectId(e.target.value)}
              >
                {data.projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.code} · {p.name}
                  </option>
                ))}
              </select>
              <input
                type="date"
                aria-label={l("Tenggat", "Due date")}
                value={due}
                onChange={(e) => setDue(e.target.value)}
              />
              <button className="primary" disabled={!name.trim()}>
                {l("Tambah", "Add")}
              </button>
            </form>
          )}
          {view === "calendar" && (
            <CalendarView
              tasks={data.tasks}
              stageOf={(t) => t.stage}
              hintOf={(t) => t.projectCode}
              canEdit={(t) => t.canEdit}
              onOpen={(id) => router.push(`/projects/tasks/${id}`)}
              update={(id, dates) => run(() => api(`/project-tasks/${id}`, { method: "PATCH", body: dates }))}
            />
          )}
          {view === "list" && data.tasks.length === 0 && (
            <p className="muted">{l("Tidak ada tugas terbuka. 🎉", "No open tasks. 🎉")}</p>
          )}
          {(view === "list" ? sections : []).map(([key, label]) => {
            const rows = groups.get(key);
            if (!rows?.length) return null;
            const isFolded = folded.has(key);
            return (
              <div key={key} className={`my-task-group bucket-${key}`}>
                <button
                  type="button"
                  className="my-task-head"
                  aria-expanded={!isFolded}
                  onClick={() =>
                    setFolded((f) => {
                      const n = new Set(f);
                      if (n.has(key)) n.delete(key);
                      else n.add(key);
                      return n;
                    })
                  }
                >
                  {isFolded ? "▸" : "▾"} {label} <small className="muted">{rows.length}</small>
                </button>
                {!isFolded && (
                  <ul className="my-task-list">
                    {rows.map((t) => {
                      const items = data.checklist.filter((c) => c.taskId === t.id);
                      const prio = TASK_PRIORITY_LABEL[t.priority];
                      return (
                        <li key={t.id} className={t.done ? "done" : ""}>
                          <div className="my-task-row">
                            <input
                              type="checkbox"
                              checked={t.done}
                              disabled={!t.mine}
                              title={
                                t.mine
                                  ? t.done
                                    ? l("Buka lagi", "Reopen")
                                    : l("Tandai selesai", "Mark done")
                                  : l(
                                      "Hanya checklist yang ditugaskan ke Anda",
                                      "Only checklist items are yours",
                                    )
                              }
                              aria-label={l(`Selesai: ${t.name}`, `Done: ${t.name}`)}
                              onChange={() =>
                                void run(() =>
                                  api(`/me/tasks/${t.id}/complete`, {
                                    method: "POST",
                                    body: { done: !t.done },
                                  }),
                                )
                              }
                            />
                            <div className="my-task-main">
                              <Link href={`/projects/tasks/${t.id}`}>{t.name}</Link>
                              <div className="muted small">
                                <Link href={`/projects/${t.projectId}?tab=tasks`}>{t.projectCode}</Link>
                                {t.stage && (
                                  <>
                                    {" · "}
                                    <span
                                      className="status-dot"
                                      style={{ background: t.stage.color }}
                                      aria-hidden
                                    />{" "}
                                    {t.stage.name}
                                  </>
                                )}
                                {t.checklistTotal > 0 && ` · ☑ ${t.checklistDone}/${t.checklistTotal}`}
                                {t.recurrence && ` · 🔁 ${describeRecurrence(t.recurrence, lang)}`}
                                {t.blocked && ` · ⛔ ${l("diblokir", "blocked")}`}
                              </div>
                            </div>
                            {t.priority !== "normal" && prio && (
                              <span className={`badge prio-${t.priority}`}>{prio[lang]}</span>
                            )}
                            <span
                              className={`my-task-due${t.bucket === "overdue" && !t.done ? " late" : ""}`}
                            >
                              {t.dateDeadline ? formatDate(t.dateDeadline, locale) : "—"}
                            </span>
                            {!t.done && <TimerButton taskId={t.id} compact />}
                          </div>
                          {items.length > 0 && (
                            <ul className="checklist my-task-checklist">
                              {items.map((c) => (
                                <li key={c.id} className={c.done ? "done" : ""}>
                                  <label>
                                    <input
                                      type="checkbox"
                                      checked={c.done}
                                      onChange={() =>
                                        void run(() =>
                                          api(`/me/tasks/checklist/${c.id}`, {
                                            method: "POST",
                                            body: { done: !c.done },
                                          }),
                                        )
                                      }
                                    />{" "}
                                    {c.name}
                                  </label>
                                </li>
                              ))}
                            </ul>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            );
          })}
        </section>
      )}
    </>
  );
}
