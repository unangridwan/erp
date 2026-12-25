"use client";

import { NumberInput } from "../../number-input";
import { textToDoc, type DocNode } from "@erp/shared";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { api } from "../../../lib/api";
import { useI18n } from "../../../lib/i18n";
import { Chatter } from "../../chatter";
import { RecordDocuments } from "../../dms/record-documents";
import { ask, toast } from "../../feedback";
import { errorText, todayIso } from "../common";
import {
  AssigneeCell,
  CustomValueInput,
  DateCell,
  PriorityCell,
  StatusCell,
  StatusDot,
  TagsCell,
} from "./cells";
import { GuestThread } from "./guest-thread";
import { RecurrenceCell, WatchButton } from "./task-extras";
import { TimerButton } from "../timer";
import type { Board, BoardTask, TaskPatch } from "./types";

const DocEditor = dynamic(() => import("../../docs/doc-editor"), {
  ssr: false,
  loading: () => <div className="doc-prose compact" aria-busy="true" />,
});

interface Dep {
  id: string;
  taskId: string;
  name: string;
  done: boolean;
}
interface Detail extends BoardTask {
  descriptionDoc: unknown;
  project: { id: string; code: string; name: string };
  parent: { id: string; name: string } | null;
  checklist: {
    id: string;
    name: string;
    done: boolean;
    assigneeId: string | null;
    assigneeName: string | null;
  }[];
  waitingOn: Dep[];
  blocks: Dep[];
  subtaskList: BoardTask[];
}

/**
 * Isi panel detail tugas: judul, status, penanggung jawab, tanggal, prioritas, tag, estimasi, field kustom, deskripsi,
 * checklist, subtugas, dependensi, lampiran, dan komentar. Dipakai di drawer papan dan halaman tugas.
 */
export function TaskDetail({
  taskId,
  board,
  onChanged,
  onOpen,
  onClose,
}: {
  taskId: string;
  board: Board;
  /** Dipanggil setelah perubahan agar papan dimuat ulang. */
  onChanged: () => void;
  onOpen?: (id: string) => void;
  onClose?: () => void;
}) {
  const { l } = useI18n();
  const [t, setT] = useState<Detail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const [name, setName] = useState("");
  const [item, setItem] = useState("");
  const [sub, setSub] = useState("");
  const [depId, setDepId] = useState("");
  const ro = !board.canEdit;
  const today = todayIso();

  const load = useCallback(
    () =>
      api<Detail>(`/project-tasks/${taskId}`).then(
        (d) => {
          setT(d);
          setName(d.name);
          setError(null);
        },
        (e) => setError(errorText(e)),
      ),
    [taskId],
  );
  useEffect(() => {
    void load();
  }, [load]);

  const after = async () => {
    await load();
    setVersion((v) => v + 1);
    onChanged();
  };
  const run = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
      await after();
    } catch (e) {
      toast.error(errorText(e));
    }
  };
  const patch = (p: TaskPatch) =>
    run(async () => {
      try {
        await api(`/project-tasks/${taskId}`, { method: "PATCH", body: p });
      } catch (e) {
        if (p.stageId && !p.force && board.canManage) {
          const ok = await ask({
            title: l("Tugas masih diblokir", "Task is blocked"),
            message: `${errorText(e)}\n\n${l("Tandai selesai tetap?", "Mark as done anyway?")}`,
            confirmLabel: l("Paksa selesai", "Force done"),
          });
          if (ok) return api(`/project-tasks/${taskId}`, { method: "PATCH", body: { ...p, force: true } });
          return;
        }
        throw e;
      }
    });

  const allTags = useMemo(
    () => [...new Set(board.tasks.flatMap((x) => x.tags))].sort((a, b) => a.localeCompare(b, "id")),
    [board.tasks],
  );

  if (error)
    return (
      <p className="error" role="alert">
        {error}
      </p>
    );
  if (!t) return <p className="muted">{l("Memuat…", "Loading…")}</p>;

  const candidates = board.tasks.filter((x) => x.id !== t.id && !t.waitingOn.some((d) => d.taskId === x.id));
  const pct = t.checklist.length
    ? Math.round((t.checklist.filter((c) => c.done).length / t.checklist.length) * 100)
    : null;

  return (
    <div className="task-detail">
      <div className="task-detail-top">
        {t.parent && (
          <button type="button" className="link small" onClick={() => onOpen?.(t.parent!.id)}>
            ↰ {t.parent.name}
          </button>
        )}
        <input
          className="task-detail-name"
          aria-label={l("Nama tugas", "Task name")}
          value={name}
          readOnly={ro}
          onChange={(e) => setName(e.target.value)}
          onBlur={() => name.trim() && name !== t.name && void patch({ name: name.trim() })}
          onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
        />
        {t.blocked && (
          <p className="badge danger">
            ⛔ {l("Menunggu", "Waiting on")}:{" "}
            {t.waitingOn
              .filter((d) => !d.done)
              .map((d) => d.name)
              .join(", ")}
          </p>
        )}
        <div className="task-detail-actions">
          <TimerButton taskId={t.id} />
          <WatchButton taskId={t.id} version={version} />
        </div>
      </div>

      <dl className="task-props">
        <dt>{l("Status", "Status")}</dt>
        <dd>
          <StatusCell
            value={t.stageId}
            stages={board.stages}
            disabled={ro}
            onChange={(v) => void patch({ stageId: v })}
          />
        </dd>
        <dt>{l("Penanggung jawab", "Assignees")}</dt>
        <dd>
          <AssigneeCell
            value={t.assigneeIds}
            people={board.people}
            disabled={ro}
            onChange={(ids) => void patch({ assigneeIds: ids })}
          />
        </dd>
        <dt>{l("Tanggal", "Dates")}</dt>
        <dd className="date-range">
          <DateCell
            label={l("Mulai", "Start")}
            value={t.dateStart}
            disabled={ro}
            onChange={(v) => void patch({ dateStart: v })}
          />
          <span aria-hidden>→</span>
          <DateCell
            label={l("Tenggat", "Due")}
            value={t.dateDeadline}
            overdue={!t.done && !!t.dateDeadline && t.dateDeadline < today}
            disabled={ro}
            onChange={(v) => void patch({ dateDeadline: v })}
          />
        </dd>
        <dt>{l("Berulang", "Repeats")}</dt>
        <dd>
          <RecurrenceCell
            value={t.recurrence ?? null}
            disabled={ro}
            onChange={(v) => void patch({ recurrence: v })}
          />
        </dd>
        <dt>{l("Prioritas", "Priority")}</dt>
        <dd>
          <PriorityCell value={t.priority} disabled={ro} onChange={(v) => void patch({ priority: v })} />
        </dd>
        <dt>{l("Tag", "Tags")}</dt>
        <dd>
          <TagsCell
            value={t.tags}
            allTags={allTags}
            disabled={ro}
            onChange={(tags) => void patch({ tags })}
          />
        </dd>
        <dt>{l("Estimasi / tercatat", "Estimate / logged")}</dt>
        <dd>
          <EstimateInput
            key={`est${t.estimateHours}`}
            saved={t.estimateHours ? String(Number(t.estimateHours)) : ""}
            readOnly={ro}
            onSave={(v) => void patch({ estimateHours: v || null })}
          />{" "}
          {l("jam", "h")} · {t.hours} {l("jam tercatat", "h logged")}
        </dd>
        {board.fields.map((f) => (
          <FragmentField key={f.id} label={f.name}>
            <CustomValueInput
              field={f}
              value={t.customValues[f.id]}
              people={board.people}
              disabled={ro}
              onChange={(v) => void patch({ customValues: { [f.id]: v } })}
            />
          </FragmentField>
        ))}
      </dl>

      <section className="task-section">
        <h3>{l("Deskripsi", "Description")}</h3>
        <DocEditor
          key={t.id}
          compact
          content={(t.descriptionDoc as DocNode | null) ?? textToDoc(t.description)}
          editable={!ro}
          label={l("Deskripsi", "Description")}
          placeholder={l(
            "Tulis detail pekerjaan… ketik '/' untuk format",
            "Describe the work… type '/' for formatting",
          )}
          onChange={() => undefined}
          onBlur={(doc) => {
            const before = JSON.stringify((t.descriptionDoc as DocNode | null) ?? textToDoc(t.description));
            if (JSON.stringify(doc) !== before) void patch({ descriptionDoc: doc });
          }}
        />
      </section>

      <section className="task-section">
        <h3>
          {l("Checklist", "Checklist")} {pct != null && <small className="muted">{pct}%</small>}
        </h3>
        {pct != null && (
          <span className="meter ok" role="img" aria-label={`${pct}%`}>
            <span style={{ width: `${pct}%` }} />
          </span>
        )}
        <ul className="checklist">
          {t.checklist.map((c) => (
            <li key={c.id} className={c.done ? "done" : ""}>
              <label>
                <input
                  type="checkbox"
                  checked={c.done}
                  disabled={ro}
                  onChange={() =>
                    void run(() =>
                      api(`/project-tasks/checklist/${c.id}`, { method: "PATCH", body: { done: !c.done } }),
                    )
                  }
                />{" "}
                {c.name}
              </label>
              {c.assigneeName && <small className="muted"> · {c.assigneeName}</small>}
              {!ro && (
                <button
                  type="button"
                  className="link"
                  aria-label={l(`Hapus ${c.name}`, `Remove ${c.name}`)}
                  onClick={() =>
                    void run(() => api(`/project-tasks/checklist/${c.id}`, { method: "DELETE" }))
                  }
                >
                  ✕
                </button>
              )}
            </li>
          ))}
        </ul>
        {!ro && (
          <form
            className="quick-add"
            onSubmit={(e: FormEvent) => {
              e.preventDefault();
              if (!item.trim()) return;
              void run(() =>
                api(`/project-tasks/${t.id}/checklist`, { method: "POST", body: { name: item.trim() } }),
              ).then(() => setItem(""));
            }}
          >
            <input
              aria-label={l("Butir checklist baru", "New checklist item")}
              placeholder={l("+ Butir checklist", "+ Checklist item")}
              value={item}
              onChange={(e) => setItem(e.target.value)}
            />
          </form>
        )}
      </section>

      <section className="task-section">
        <h3>
          {l("Subtugas", "Subtasks")} <small className="muted">{t.subtaskList.length}</small>
        </h3>
        <ul className="plain-list">
          {t.subtaskList.map((s) => (
            <li key={s.id} className={s.done ? "done" : ""}>
              <StatusDot stage={board.stages.find((x) => x.id === s.stageId)} />{" "}
              <button type="button" className="link" onClick={() => onOpen?.(s.id)}>
                {s.name}
              </button>
            </li>
          ))}
        </ul>
        {!ro && (
          <form
            className="quick-add"
            onSubmit={(e: FormEvent) => {
              e.preventDefault();
              if (!sub.trim()) return;
              void run(() =>
                api("/project-tasks", {
                  method: "POST",
                  body: { projectId: t.projectId, parentId: t.id, name: sub.trim() },
                }),
              ).then(() => setSub(""));
            }}
          >
            <input
              aria-label={l("Subtugas baru", "New subtask")}
              placeholder={l("+ Subtugas", "+ Subtask")}
              value={sub}
              onChange={(e) => setSub(e.target.value)}
            />
          </form>
        )}
      </section>

      <section className="task-section">
        <h3>{l("Dependensi", "Dependencies")}</h3>
        <p className="muted small">{l("Tugas ini menunggu:", "This task waits on:")}</p>
        <ul className="plain-list">
          {t.waitingOn.map((d) => (
            <li key={d.id} className={d.done ? "done" : ""}>
              {d.done ? "✓" : "⏳"}{" "}
              <button type="button" className="link" onClick={() => onOpen?.(d.taskId)}>
                {d.name}
              </button>
              {!ro && (
                <button
                  type="button"
                  className="link"
                  aria-label={l(`Lepas ${d.name}`, `Remove ${d.name}`)}
                  onClick={() =>
                    void run(() => api(`/project-tasks/${t.id}/dependencies/${d.id}`, { method: "DELETE" }))
                  }
                >
                  ✕
                </button>
              )}
            </li>
          ))}
        </ul>
        {!ro && (
          <form
            className="quick-add"
            onSubmit={(e) => {
              e.preventDefault();
              if (!depId) return;
              void run(() =>
                api(`/project-tasks/${t.id}/dependencies`, { method: "POST", body: { dependsOnId: depId } }),
              ).then(() => setDepId(""));
            }}
          >
            <select
              aria-label={l("Tambah tugas yang ditunggu", "Add a task to wait on")}
              value={depId}
              onChange={(e) => setDepId(e.target.value)}
            >
              <option value="">{l("+ Menunggu tugas…", "+ Wait on task…")}</option>
              {candidates.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
            <button disabled={!depId}>{l("Tambah", "Add")}</button>
          </form>
        )}
        {t.blocks.length > 0 && (
          <>
            <p className="muted small">{l("Ditunggu oleh:", "Blocking:")}</p>
            <ul className="plain-list">
              {t.blocks.map((d) => (
                <li key={d.id}>
                  <button type="button" className="link" onClick={() => onOpen?.(d.taskId)}>
                    {d.name}
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
      </section>

      {!ro && (
        <div className="form-actions">
          <button
            type="button"
            onClick={() =>
              void run(async () => {
                const copy = await api<{ id: string }>(`/project-tasks/${t.id}/duplicate`, {
                  method: "POST",
                });
                onOpen?.(copy.id);
              })
            }
          >
            {l("Duplikat", "Duplicate")}
          </button>
          <Link href={`/projects/tasks/${t.id}`}>{l("Buka halaman penuh", "Open full page")}</Link>
          <button
            type="button"
            className="link danger"
            onClick={async () => {
              if (
                !(await ask({
                  message: l(
                    `Hapus tugas "${t.name}" beserta subtugasnya?`,
                    `Delete "${t.name}" and its subtasks?`,
                  ),
                  danger: true,
                }))
              )
                return;
              try {
                await api(`/project-tasks/${t.id}`, { method: "DELETE" });
                onChanged();
                onClose?.();
              } catch (e) {
                toast.error(errorText(e));
              }
            }}
          >
            {l("Hapus", "Delete")}
          </button>
        </div>
      )}

      <GuestThread
        taskId={t.id}
        version={version}
        disabled={ro}
        onToggle={(visibleToGuest) => void patch({ visibleToGuest })}
      />
      <RecordDocuments model="project_task" id={t.id} />
      <Chatter model="project_task" id={t.id} version={version} labels={{}} />
    </div>
  );
}

function FragmentField({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </>
  );
}

/** Estimasi jam: disimpan saat keluar dari isian. */
function EstimateInput({
  saved,
  readOnly,
  onSave,
}: {
  saved: string;
  readOnly: boolean;
  onSave: (v: string) => void;
}) {
  const { l } = useI18n();
  const [value, setValue] = useState(saved);
  return (
    <NumberInput
      className="cell-input num"
      aria-label={l("Estimasi jam", "Estimate (h)")}
      value={value}
      readOnly={readOnly}
      onChange={(e) => setValue(e.target.value)}
      onBlur={() => {
        if (value !== saved) onSave(value);
      }}
    />
  );
}
