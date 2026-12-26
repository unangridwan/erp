"use client";

import { groupTasks } from "@erp/shared";
import { useState, type FormEvent } from "react";
import { formatDate } from "../../../lib/format";
import { useI18n } from "../../../lib/i18n";
import { todayIso } from "../common";
import { Avatars, TagList, TaskBadges } from "./cells";
import { DRAGGABLE_GROUPS, groupLabel, groupPatch } from "./labels";
import type { ViewProps } from "./list-view";
import type { BoardTask } from "./types";

/**
 * Papan kanban: kolom per status (atau grup lain: prioritas, penanggung jawab, field pilihan). Seret kartu antar kolom
 * mengubah nilai grupnya; seret di dalam kolom status mengurutkan. Batas WIP opsional per status.
 */
export function BoardView({ board, tasks, config, onOpen, update, create, reorder }: ViewProps) {
  const { l, locale } = useI18n();
  const today = todayIso();
  const groupBy = config.groupBy === "none" ? "stage" : config.groupBy;
  const groups = groupTasks(
    tasks,
    groupBy,
    { today, me: board.me },
    groupBy === "stage" ? board.stages.map((s) => s.id) : [],
  );
  const [drop, setDrop] = useState<string | null>(null);
  const [quick, setQuick] = useState<{ key: string; name: string } | null>(null);
  const draggable = board.canEdit && DRAGGABLE_GROUPS(groupBy);
  const stage = (id: string | null) => board.stages.find((s) => s.id === id);

  async function onDrop(key: string, beforeId: string | null, id: string) {
    const t = tasks.find((x) => x.id === id);
    if (!t) return;
    const group = groups.find((g) => g.key === key);
    const sameGroup = group?.tasks.some((x) => x.id === id);
    if (!sameGroup) {
      if (groupBy === "assignee") {
        // Pindah dari kolom orang lain: ganti orang itu dengan orang kolom tujuan.
        const from = groups.find((g) => g.tasks.some((x) => x.id === id))?.key ?? "";
        const ids = t.assigneeIds.filter((x) => x !== from);
        await update(id, { assigneeIds: key ? [...new Set([key, ...ids])] : [] });
      } else await update(id, groupPatch(groupBy, key, board));
    }
    if (groupBy === "stage" && config.sortBy === "sequence" && group) {
      const order = group.tasks.map((x) => x.id).filter((x) => x !== id);
      const at = beforeId ? order.indexOf(beforeId) : -1;
      if (at >= 0) order.splice(at, 0, id);
      else order.push(id);
      if (sameGroup || beforeId) await reorder(order);
    }
  }

  async function quickCreate(e: FormEvent) {
    e.preventDefault();
    if (!quick?.name.trim()) return;
    await create({ name: quick.name.trim(), ...groupPatch(groupBy, quick.key, board) });
    setQuick(null);
  }

  const card = (t: BoardTask, key: string) => (
    <article
      key={t.id}
      className={`kanban-card task-card${t.done ? " done" : ""}`}
      draggable={draggable}
      onDragStart={(e) => e.dataTransfer.setData("text/plain", t.id)}
      onDragOver={(e) => draggable && e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        e.stopPropagation();
        setDrop(null);
        const id = e.dataTransfer.getData("text/plain");
        if (id && id !== t.id) void onDrop(key, t.id, id);
      }}
    >
      {groupBy !== "stage" && (
        <span className="card-status" style={{ ["--tag" as string]: stage(t.stageId)?.color }}>
          ● {stage(t.stageId)?.name}
        </span>
      )}
      <button type="button" className="link task-title" onClick={() => onOpen(t.id)}>
        {t.name}
      </button>
      {t.tags.length > 0 && <TagList tags={t.tags} />}
      <span className="meta">
        <Avatars ids={t.assigneeIds} people={board.people} />
        {t.dateDeadline && (
          <span className={!t.done && t.dateDeadline < today ? "overdue" : ""}>
            ⏰ {formatDate(t.dateDeadline, locale)}
          </span>
        )}
      </span>
      <span className="meta">
        <TaskBadges task={t} />
        {t.priority !== "normal" && (
          <span className={`prio prio-${t.priority}`}>
            {t.priority === "urgent"
              ? l("Mendesak", "Urgent")
              : t.priority === "high"
                ? l("Tinggi", "High")
                : l("Rendah", "Low")}
          </span>
        )}
      </span>
      {board.canEdit && groupBy === "stage" && (
        <select
          className="task-move"
          aria-label={l("Pindah ke status", "Move to status")}
          value={t.stageId ?? ""}
          onChange={(e) => void update(t.id, { stageId: e.target.value })}
        >
          {board.stages.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>
      )}
    </article>
  );

  return (
    <div className="kanban task-kanban">
      {groups.map((g) => {
        const label = groupLabel(groupBy, g.key, board, l);
        const limit = groupBy === "stage" ? config.wipLimits[g.key] : undefined;
        const folded = groupBy === "stage" && stage(g.key)?.fold && g.tasks.length > 0 && drop !== g.key;
        return (
          <section
            key={g.key || "__none"}
            className={`kanban-col${drop === g.key ? " drop" : ""}${limit && g.tasks.length > limit ? " over-wip" : ""}`}
            aria-label={label.text}
            style={{ borderTop: `3px solid ${label.color ?? "var(--border)"}` }}
            onDragOver={(e) => {
              if (!draggable) return;
              e.preventDefault();
              setDrop(g.key);
            }}
            onDragLeave={() => setDrop(null)}
            onDrop={(e) => {
              e.preventDefault();
              setDrop(null);
              const id = e.dataTransfer.getData("text/plain");
              if (id) void onDrop(g.key, null, id);
            }}
          >
            <header>
              <strong>{label.text}</strong>
              <small>
                {g.tasks.length}
                {limit ? ` / ${limit}` : ""}
              </small>
            </header>
            {board.canEdit &&
              (quick?.key === g.key ? (
                <form className="kanban-card" onSubmit={quickCreate}>
                  <input
                    autoFocus
                    required
                    aria-label={l("Nama tugas baru", "New task name")}
                    placeholder={l("Nama tugas", "Task name")}
                    value={quick.name}
                    onChange={(e) => setQuick({ ...quick, name: e.target.value })}
                    onKeyDown={(e) => e.key === "Escape" && setQuick(null)}
                  />
                  <span>
                    <button className="primary">{l("Tambah", "Add")}</button>{" "}
                    <button type="button" className="link" onClick={() => setQuick(null)}>
                      {l("Batal", "Cancel")}
                    </button>
                  </span>
                </form>
              ) : (
                <button type="button" className="link" onClick={() => setQuick({ key: g.key, name: "" })}>
                  + {l("Tambah tugas", "Add task")}
                </button>
              ))}
            {folded ? (
              <p className="muted">
                {l(`${g.tasks.length} tugas (dilipat)`, `${g.tasks.length} tasks (folded)`)}
              </p>
            ) : (
              g.tasks.map((t) => card(t, g.key))
            )}
          </section>
        );
      })}
    </div>
  );
}
