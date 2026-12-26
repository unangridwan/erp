"use client";

import { groupTasks, type ViewConfig } from "@erp/shared";
import { Fragment, useMemo, useState, type FormEvent } from "react";
import { useI18n } from "../../../lib/i18n";
import { todayIso } from "../common";
import {
  AssigneeCell,
  CustomValueInput,
  DateCell,
  PriorityCell,
  StatusCell,
  TagsCell,
  TaskBadges,
} from "./cells";
import { groupLabel, groupPatch } from "./labels";
import type { Board, BoardTask, TaskPatch } from "./types";

export interface ViewProps {
  board: Board;
  tasks: BoardTask[];
  config: ViewConfig;
  selected: Set<string>;
  setSelected: (s: Set<string>) => void;
  onOpen: (id: string) => void;
  update: (id: string, patch: TaskPatch) => Promise<boolean>;
  create: (body: Record<string, unknown>) => Promise<{ id: string } | null>;
  reorder: (ids: string[], stageId?: string) => Promise<unknown>;
}

type Col = { key: string; label: string; className?: string; render: (t: BoardTask) => React.ReactNode };

/** Kolom yang tersedia (List memakai subset bawaan, Tabel semua atau pilihan view). */
export function useColumns(board: Board, onChange: ViewProps["update"]): Col[] {
  const { l, locale } = useI18n();
  const today = todayIso();
  const ro = !board.canEdit;
  const allTags = useMemo(
    () => [...new Set(board.tasks.flatMap((t) => t.tags))].sort((a, b) => a.localeCompare(b, "id")),
    [board.tasks],
  );
  const nf = (v: number) =>
    v.toLocaleString(locale === "id" ? "id-ID" : "en-US", { maximumFractionDigits: 2 });
  return [
    {
      key: "stage",
      label: l("Status", "Status"),
      render: (t) => (
        <StatusCell
          value={t.stageId}
          stages={board.stages}
          disabled={ro}
          onChange={(v) => void onChange(t.id, { stageId: v })}
        />
      ),
    },
    {
      key: "assignee",
      label: l("Penanggung jawab", "Assignees"),
      render: (t) => (
        <AssigneeCell
          value={t.assigneeIds}
          people={board.people}
          disabled={ro}
          onChange={(ids) => void onChange(t.id, { assigneeIds: ids })}
        />
      ),
    },
    {
      key: "dateStart",
      label: l("Mulai", "Start"),
      render: (t) => (
        <DateCell
          label={l("Mulai", "Start")}
          value={t.dateStart}
          disabled={ro}
          onChange={(v) => void onChange(t.id, { dateStart: v })}
        />
      ),
    },
    {
      key: "dateDeadline",
      label: l("Tenggat", "Due"),
      render: (t) => (
        <DateCell
          label={l("Tenggat", "Due")}
          value={t.dateDeadline}
          overdue={!t.done && !!t.dateDeadline && t.dateDeadline < today}
          disabled={ro}
          onChange={(v) => void onChange(t.id, { dateDeadline: v })}
        />
      ),
    },
    {
      key: "priority",
      label: l("Prioritas", "Priority"),
      render: (t) => (
        <PriorityCell
          value={t.priority}
          disabled={ro}
          onChange={(v) => void onChange(t.id, { priority: v })}
        />
      ),
    },
    {
      key: "tags",
      label: l("Tag", "Tags"),
      render: (t) => (
        <TagsCell
          value={t.tags}
          allTags={allTags}
          disabled={ro}
          onChange={(tags) => void onChange(t.id, { tags })}
        />
      ),
    },
    {
      key: "estimateHours",
      label: l("Estimasi (jam)", "Estimate (h)"),
      className: "num",
      render: (t) => (t.estimateHours ? nf(Number(t.estimateHours)) : <span className="muted">—</span>),
    },
    {
      key: "hours",
      label: l("Jam tercatat", "Logged (h)"),
      className: "num",
      render: (t) => (t.hours ? nf(t.hours) : <span className="muted">—</span>),
    },
    ...board.fields.map((f): Col => ({
      key: `cf:${f.id}`,
      label: f.name,
      render: (t) => (
        <CustomValueInput
          field={f}
          value={t.customValues[f.id]}
          people={board.people}
          disabled={ro}
          onChange={(v) => void onChange(t.id, { customValues: { [f.id]: v } })}
        />
      ),
    })),
  ];
}

const LIST_DEFAULT = ["stage", "assignee", "dateDeadline", "priority", "tags"];

/**
 * Daftar tugas: dikelompokkan (bisa dilipat), subtugas bersarang, sel bisa diedit langsung, pilih banyak, seret untuk
 * mengurutkan, dan tambah cepat per grup. Mode `table` = datar dengan semua kolom (atau kolom pilihan view).
 */
export function ListView(props: ViewProps & { mode: "list" | "table" }) {
  const { board, tasks, config, selected, setSelected, onOpen, update, create, reorder, mode } = props;
  const { l } = useI18n();
  const today = todayIso();
  const all = useColumns(board, update);
  const wanted = config.columns.length
    ? config.columns
    : mode === "table"
      ? all.map((c) => c.key)
      : LIST_DEFAULT;
  const cols = wanted.map((k) => all.find((c) => c.key === k)).filter((c): c is Col => !!c);
  const [folded, setFolded] = useState<Set<string>>(new Set());
  const [closedParents, setClosedParents] = useState<Set<string>>(new Set());
  const [adding, setAdding] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [dragId, setDragId] = useState<string | null>(null);
  const groupBy = mode === "table" ? "none" : config.groupBy;
  const groups = groupTasks(
    tasks,
    groupBy,
    { today, me: board.me, fields: board.fields },
    groupBy === "stage" ? board.stages.map((s) => s.id) : [],
  );
  const canDrag =
    board.canEdit && config.sortBy === "sequence" && (groupBy === "stage" || groupBy === "none");

  const toggle = (set: Set<string>, key: string) => {
    const n = new Set(set);
    if (n.has(key)) n.delete(key);
    else n.add(key);
    return n;
  };

  async function quickAdd(e: FormEvent, key: string) {
    e.preventDefault();
    const name = draft.trim();
    if (!name) return;
    await create({ name, ...groupPatch(groupBy, key, board) });
    setDraft("");
  }

  function rowsOf(groupTasksList: BoardTask[]) {
    const inGroup = new Set(groupTasksList.map((t) => t.id));
    const children = new Map<string, BoardTask[]>();
    const roots: BoardTask[] = [];
    for (const t of groupTasksList) {
      if (mode === "list" && t.parentId && inGroup.has(t.parentId))
        children.set(t.parentId, [...(children.get(t.parentId) ?? []), t]);
      else roots.push(t);
    }
    const out: { task: BoardTask; depth: number; hasKids: boolean }[] = [];
    const walk = (t: BoardTask, depth: number) => {
      const kids = children.get(t.id) ?? [];
      out.push({ task: t, depth, hasKids: kids.length > 0 });
      if (!closedParents.has(t.id)) for (const k of kids) walk(k, depth + 1);
    };
    for (const r of roots) walk(r, 0);
    return out;
  }

  const allIds = tasks.map((t) => t.id);
  const allOn = allIds.length > 0 && allIds.every((id) => selected.has(id));

  return (
    <div className="table-scroll task-list-wrap">
      <table className={`task-list no-stack ${mode}`}>
        <thead>
          <tr>
            <th className="sel">
              <input
                type="checkbox"
                aria-label={l("Pilih semua", "Select all")}
                checked={allOn}
                onChange={() => setSelected(allOn ? new Set() : new Set(allIds))}
              />
            </th>
            <th className="name-col">{l("Tugas", "Task")}</th>
            {cols.map((c) => (
              <th key={c.key} className={c.className}>
                {c.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {groups.map((g) => {
            const label = groupLabel(groupBy, g.key, board, l);
            const isFolded = folded.has(g.key);
            const rows = rowsOf(g.tasks);
            return (
              <Fragment key={g.key || "__none"}>
                {groupBy !== "none" && (
                  <tr className="group-row">
                    <th colSpan={cols.length + 2}>
                      <button
                        type="button"
                        className="link group-toggle"
                        aria-expanded={!isFolded}
                        onClick={() => setFolded(toggle(folded, g.key))}
                      >
                        <span aria-hidden>{isFolded ? "▸" : "▾"}</span>
                        {label.color && (
                          <span className="status-dot" style={{ background: label.color }} aria-hidden />
                        )}
                        {label.text}
                      </button>{" "}
                      <small className="muted">{g.tasks.length}</small>
                      {groupBy === "stage" && config.wipLimits[g.key] ? (
                        <small className={g.tasks.length > config.wipLimits[g.key]! ? "overdue" : "muted"}>
                          {" "}
                          · WIP {g.tasks.length}/{config.wipLimits[g.key]}
                        </small>
                      ) : null}
                    </th>
                  </tr>
                )}
                {!isFolded &&
                  rows.map(({ task: t, depth, hasKids }) => (
                    <tr
                      key={`${g.key}:${t.id}`}
                      className={`task-row${t.done ? " done" : ""}${selected.has(t.id) ? " selected" : ""}${dragId === t.id ? " dragging" : ""}`}
                      draggable={canDrag}
                      onDragStart={(e) => {
                        e.dataTransfer.setData("text/plain", t.id);
                        setDragId(t.id);
                      }}
                      onDragEnd={() => setDragId(null)}
                      onDragOver={(e) => canDrag && dragId && e.preventDefault()}
                      onDrop={(e) => {
                        e.preventDefault();
                        const id = e.dataTransfer.getData("text/plain");
                        setDragId(null);
                        if (!id || id === t.id) return;
                        const order = g.tasks.map((x) => x.id).filter((x) => x !== id);
                        order.splice(order.indexOf(t.id), 0, id);
                        void reorder(order, groupBy === "stage" ? g.key : undefined);
                      }}
                    >
                      <td className="sel">
                        <input
                          type="checkbox"
                          aria-label={l(`Pilih ${t.name}`, `Select ${t.name}`)}
                          checked={selected.has(t.id)}
                          onChange={() => setSelected(toggle(selected, t.id))}
                        />
                      </td>
                      <td className="name-col">
                        <span className="task-name" style={{ paddingLeft: depth * 20 }}>
                          {hasKids ? (
                            <button
                              type="button"
                              className="link twisty"
                              aria-label={
                                closedParents.has(t.id)
                                  ? l("Buka subtugas", "Expand")
                                  : l("Tutup subtugas", "Collapse")
                              }
                              onClick={() => setClosedParents(toggle(closedParents, t.id))}
                            >
                              {closedParents.has(t.id) ? "▸" : "▾"}
                            </button>
                          ) : (
                            depth > 0 && <span className="twisty muted">↳</span>
                          )}
                          <button type="button" className="link task-open" onClick={() => onOpen(t.id)}>
                            {t.name}
                          </button>
                          <TaskBadges task={t} />
                        </span>
                      </td>
                      {cols.map((c) => (
                        <td key={c.key} className={c.className}>
                          {c.render(t)}
                        </td>
                      ))}
                    </tr>
                  ))}
                {!isFolded && board.canEdit && (
                  <tr className="add-row">
                    <td />
                    <td colSpan={cols.length + 1}>
                      {adding === g.key ? (
                        <form className="quick-add" onSubmit={(e) => void quickAdd(e, g.key)}>
                          <input
                            autoFocus
                            aria-label={l("Nama tugas baru", "New task name")}
                            placeholder={l("Nama tugas, Enter untuk simpan", "Task name, Enter to save")}
                            value={draft}
                            onChange={(e) => setDraft(e.target.value)}
                            onKeyDown={(e) => e.key === "Escape" && setAdding(null)}
                          />
                          <button className="primary">{l("Tambah", "Add")}</button>
                          <button type="button" className="link" onClick={() => setAdding(null)}>
                            {l("Batal", "Cancel")}
                          </button>
                        </form>
                      ) : (
                        <button
                          type="button"
                          className="link"
                          onClick={() => {
                            setAdding(g.key);
                            setDraft("");
                          }}
                        >
                          + {l("Tambah tugas", "Add task")}
                        </button>
                      )}
                    </td>
                  </tr>
                )}
              </Fragment>
            );
          })}
          {!tasks.length && (
            <tr>
              <td colSpan={cols.length + 2} className="muted">
                {l("Tidak ada tugas yang cocok dengan view ini.", "No tasks match this view.")}
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}
