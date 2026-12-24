"use client";

import {
  applyTaskFilter,
  defaultViewConfig,
  PROJECT_VIEW_KIND_LABEL,
  PROJECT_VIEW_KIND_VALUES,
  sortTasks,
  TASK_PRIORITY_LABEL,
  viewConfigSchema,
  type ProjectViewKind,
  type ViewConfig,
} from "@erp/shared";
import { useCallback, useEffect, useMemo, useState } from "react";
import { api } from "../../../lib/api";
import { useI18n } from "../../../lib/i18n";
import { ask, Modal, toast } from "../../feedback";
import { errorText, todayIso } from "../common";
import { BoardView } from "./board-view";
import { CalendarView } from "./calendar-view";
import { Popover } from "./cells";
import { FilterBar } from "./filter-bar";
import { GanttView } from "./gantt-view";
import { ListView, useColumns } from "./list-view";
import { TaskDetail } from "./task-detail";
import type { SavedView } from "./types";
import { useBoard } from "./use-board";

const ICON: Record<ProjectViewKind, string> = {
  list: "☰",
  board: "▦",
  calendar: "▤",
  gantt: "▬",
  table: "▥",
};

interface Active {
  /** null = view bawaan untuk jenis ini (tidak tersimpan). */
  viewId: string | null;
  kind: ProjectViewKind;
  config: ViewConfig;
}

const parseConfig = (c: unknown, kind: ProjectViewKind) => {
  const r = viewConfigSchema.safeParse({ ...defaultViewConfig(kind), ...(c as object) });
  return r.success ? r.data : defaultViewConfig(kind);
};

function readUrl() {
  if (typeof window === "undefined") return { view: null, task: null };
  const q = new URLSearchParams(window.location.search);
  return { view: q.get("view"), task: q.get("task") };
}
function writeUrl(view: string | null, task: string | null) {
  const u = new URL(window.location.href);
  if (view) u.searchParams.set("view", view);
  else u.searchParams.delete("view");
  if (task) u.searchParams.set("task", task);
  else u.searchParams.delete("task");
  window.history.replaceState(null, "", u.toString());
}

/** Tab Tugas proyek ala ClickUp: view tersimpan, filter/grup/urut, aksi massal, dan panel detail tugas. */
export function TaskWorkspace({ projectId }: { projectId: string }) {
  const { l } = useI18n();
  const { board, error, reload, update, create, call } = useBoard(projectId);
  const [active, setActive] = useState<Active>(() => ({
    viewId: null,
    kind: "list",
    config: defaultViewConfig("list"),
  }));
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [openId, setOpenId] = useState<string | null>(null);
  const [narrow, setNarrow] = useState(false);
  const [newView, setNewView] = useState<{ name: string; kind: ProjectViewKind; shared: boolean } | null>(
    null,
  );
  const [inited, setInited] = useState(false);
  const columns = useColumns(
    board ?? {
      stages: [],
      tasks: [],
      fields: [],
      views: [],
      people: [],
      canEdit: false,
      canManage: false,
      me: null,
      customStages: false,
    },
    update,
  );

  useEffect(() => {
    const mq = window.matchMedia("(max-width: 720px)");
    const on = () => setNarrow(mq.matches);
    on();
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);

  // View & tugas awal dari URL (?view=<id|jenis>&task=<id>).
  useEffect(() => {
    if (!board || inited) return;
    const { view, task } = readUrl();
    const saved = board.views.find((v) => v.id === view);
    if (saved)
      setActive({ viewId: saved.id, kind: saved.kind, config: parseConfig(saved.config, saved.kind) });
    else if (view && (PROJECT_VIEW_KIND_VALUES as readonly string[]).includes(view))
      setActive({
        viewId: null,
        kind: view as ProjectViewKind,
        config: defaultViewConfig(view as ProjectViewKind),
      });
    if (task) setOpenId(task);
    setInited(true);
  }, [board, inited]);

  const choose = (a: Active) => {
    setActive(a);
    setSelected(new Set());
    writeUrl(a.viewId ?? a.kind, openId);
  };
  const open = useCallback(
    (id: string | null) => {
      setOpenId(id);
      writeUrl(active.viewId ?? active.kind, id);
    },
    [active.viewId, active.kind],
  );

  const saved = board?.views.find((v) => v.id === active.viewId) ?? null;
  const dirty =
    !!saved && JSON.stringify(parseConfig(saved.config, saved.kind)) !== JSON.stringify(active.config);
  const canSave = !!saved && (!saved.shared || !!board?.canEdit);

  const tasks = useMemo(() => {
    if (!board) return [];
    const filtered = applyTaskFilter(board.tasks, active.config, {
      today: todayIso(),
      me: board.me,
      fields: board.fields,
    });
    return sortTasks(
      filtered,
      active.config.sortBy,
      active.config.sortDir,
      board.stages.map((s) => s.id),
    );
  }, [board, active.config]);

  if (error && !board)
    return (
      <p className="error" role="alert">
        {error}
      </p>
    );
  if (!board) return <p className="muted">{l("Memuat tugas…", "Loading tasks…")}</p>;

  const reorder = (ids: string[], stageId?: string) =>
    call("/project-tasks/reorder", "POST", { ids, ...(stageId ? { stageId } : {}) });
  const props = {
    board,
    tasks,
    config: active.config,
    selected,
    setSelected,
    onOpen: open,
    update,
    create,
    reorder,
  };
  const kind = active.kind === "gantt" && narrow ? "list" : active.kind;

  async function saveView() {
    if (!saved) return;
    const r = await call(`/project-views/${saved.id}`, "PATCH", { config: active.config });
    if (r) toast.success(l("View disimpan", "View saved"));
  }
  async function createView() {
    if (!newView?.name.trim()) return;
    try {
      const row = await api<SavedView>(`/projects/${projectId}/views`, {
        method: "POST",
        body: {
          name: newView.name.trim(),
          kind: newView.kind,
          shared: newView.shared,
          config: newView.kind === active.kind ? active.config : defaultViewConfig(newView.kind),
        },
      });
      await reload();
      setNewView(null);
      choose({ viewId: row.id, kind: row.kind, config: parseConfig(row.config, row.kind) });
    } catch (e) {
      toast.error(errorText(e));
    }
  }
  async function removeView(v: SavedView) {
    if (!(await ask({ message: l(`Hapus view "${v.name}"?`, `Delete view "${v.name}"?`), danger: true })))
      return;
    if (await call(`/project-views/${v.id}`, "DELETE"))
      choose({ viewId: null, kind: v.kind, config: defaultViewConfig(v.kind) });
  }

  const ids = [...selected];
  const bulk = async (body: object) => {
    const r = await call("/project-tasks/bulk", "POST", { ids, ...body });
    if (r) setSelected(new Set());
  };

  return (
    <section className="task-workspace">
      <nav className="view-tabs" aria-label={l("View tugas", "Task views")}>
        {PROJECT_VIEW_KIND_VALUES.map((k) => (
          <button
            key={k}
            type="button"
            className={!active.viewId && active.kind === k ? "active" : ""}
            aria-pressed={!active.viewId && active.kind === k}
            onClick={() => choose({ viewId: null, kind: k, config: defaultViewConfig(k) })}
          >
            <span aria-hidden>{ICON[k]}</span> {l(...PROJECT_VIEW_KIND_LABEL[k])}
          </button>
        ))}
        {board.views.length > 0 && <span className="view-sep" aria-hidden />}
        {board.views.map((v) => (
          <span key={v.id} className={`saved-view${active.viewId === v.id ? " active" : ""}`}>
            <button
              type="button"
              aria-pressed={active.viewId === v.id}
              onClick={() => choose({ viewId: v.id, kind: v.kind, config: parseConfig(v.config, v.kind) })}
              title={v.shared ? l("Dibagikan ke proyek", "Shared with project") : l("Hanya saya", "Only me")}
            >
              <span aria-hidden>{ICON[v.kind]}</span> {v.name}
              {!v.shared && <small className="muted"> 🔒</small>}
            </button>
            {(!v.shared || board.canEdit) && active.viewId === v.id && (
              <button
                type="button"
                className="link"
                aria-label={l(`Hapus view ${v.name}`, `Delete view ${v.name}`)}
                onClick={() => void removeView(v)}
              >
                ✕
              </button>
            )}
          </span>
        ))}
        <button
          type="button"
          className="link"
          onClick={() => setNewView({ name: "", kind: active.kind, shared: false })}
        >
          ＋ {l("View", "View")}
        </button>
      </nav>

      <div className="view-head">
        <FilterBar
          board={board}
          kind={kind}
          config={active.config}
          onChange={(config) => setActive({ ...active, config })}
          columns={columns.map((c) => ({ key: c.key, label: c.label }))}
        />
        {dirty && (
          <span className="view-dirty">
            {canSave && (
              <button type="button" className="primary" onClick={() => void saveView()}>
                {l("Simpan view", "Save view")}
              </button>
            )}
            <button
              type="button"
              onClick={() => setNewView({ name: `${saved!.name} (2)`, kind: active.kind, shared: false })}
            >
              {l("Simpan sebagai…", "Save as…")}
            </button>
            <button
              type="button"
              className="link"
              onClick={() => setActive({ ...active, config: parseConfig(saved!.config, saved!.kind) })}
            >
              {l("Batalkan perubahan", "Discard")}
            </button>
          </span>
        )}
      </div>

      {selected.size > 0 && board.canEdit && (
        <div className="bulk-bar" role="toolbar" aria-label={l("Aksi massal", "Bulk actions")}>
          <strong>{l(`${selected.size} dipilih`, `${selected.size} selected`)}</strong>
          <select
            aria-label={l("Ubah status", "Set status")}
            value=""
            onChange={(e) => e.target.value && void bulk({ set: { stageId: e.target.value } })}
          >
            <option value="">{l("Status…", "Status…")}</option>
            {board.stages.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
          <select
            aria-label={l("Ubah prioritas", "Set priority")}
            value=""
            onChange={(e) => e.target.value && void bulk({ set: { priority: e.target.value } })}
          >
            <option value="">{l("Prioritas…", "Priority…")}</option>
            {Object.entries(TASK_PRIORITY_LABEL).map(([k, [id, en]]) => (
              <option key={k} value={k}>
                {l(id, en)}
              </option>
            ))}
          </select>
          <select
            aria-label={l("Tambah penanggung jawab", "Add assignee")}
            value=""
            onChange={(e) => e.target.value && void bulk({ set: { addAssigneeIds: [e.target.value] } })}
          >
            <option value="">{l("+ Penanggung jawab…", "+ Assignee…")}</option>
            {board.people.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
          <Popover
            label={l("Tenggat", "Due date")}
            trigger={<span className="chip">⏰ {l("Tenggat", "Due")}</span>}
          >
            {(close) => (
              <div className="pop-list">
                <input
                  type="date"
                  aria-label={l("Tenggat baru", "New due date")}
                  onChange={(e) => {
                    close();
                    void bulk({ set: { dateDeadline: e.target.value || null } });
                  }}
                />
              </div>
            )}
          </Popover>
          <Popover label={l("Tag", "Tag")} trigger={<span className="chip"># {l("Tag", "Tag")}</span>}>
            {(close) => (
              <form
                className="pop-list"
                onSubmit={(e) => {
                  e.preventDefault();
                  const v = String(new FormData(e.currentTarget).get("tag") ?? "").trim();
                  close();
                  if (v) void bulk({ set: { addTags: [v] } });
                }}
              >
                <input
                  name="tag"
                  autoFocus
                  aria-label={l("Tag ditambahkan", "Tag to add")}
                  placeholder={l("Tag, Enter", "Tag, Enter")}
                />
              </form>
            )}
          </Popover>
          <button
            type="button"
            className="link danger"
            onClick={async () => {
              if (
                await ask({
                  message: l(`Hapus ${ids.length} tugas?`, `Delete ${ids.length} tasks?`),
                  danger: true,
                })
              )
                await bulk({ action: "delete" });
            }}
          >
            {l("Hapus", "Delete")}
          </button>
          <button type="button" className="link" onClick={() => setSelected(new Set())}>
            {l("Batal pilih", "Clear")}
          </button>
        </div>
      )}

      {active.kind === "gantt" && narrow && (
        <p className="muted small">
          {l(
            "Gantt ditampilkan sebagai daftar di layar kecil.",
            "Gantt is shown as a list on small screens.",
          )}
        </p>
      )}
      {kind === "list" && <ListView {...props} mode="list" />}
      {kind === "table" && <ListView {...props} mode="table" />}
      {kind === "board" && <BoardView {...props} />}
      {kind === "calendar" && (
        <CalendarView
          tasks={props.tasks}
          defaultMode={props.config.calendarMode}
          stageOf={(t) => board.stages.find((s) => s.id === t.stageId)}
          canEdit={() => board.canEdit}
          onOpen={props.onOpen}
          update={props.update}
        />
      )}
      {kind === "gantt" && <GanttView {...props} />}

      <Modal open={!!openId} side title={l("Tugas", "Task")} onClose={() => open(null)}>
        {openId && (
          <TaskDetail
            key={openId}
            taskId={openId}
            board={board}
            onChanged={() => void reload()}
            onOpen={open}
            onClose={() => open(null)}
          />
        )}
      </Modal>

      <Modal
        open={!!newView}
        title={l("View baru", "New view")}
        onClose={() => setNewView(null)}
        footer={
          <>
            <button type="button" onClick={() => setNewView(null)}>
              {l("Batal", "Cancel")}
            </button>
            <button
              type="button"
              className="primary"
              disabled={!newView?.name.trim()}
              onClick={() => void createView()}
            >
              {l("Buat view", "Create view")}
            </button>
          </>
        }
      >
        {newView && (
          <form
            className="stack"
            onSubmit={(e) => {
              e.preventDefault();
              void createView();
            }}
          >
            <label className="field">
              <span>{l("Nama view", "View name")}</span>
              <input
                autoFocus
                required
                value={newView.name}
                onChange={(e) => setNewView({ ...newView, name: e.target.value })}
              />
            </label>
            <label className="field">
              <span>{l("Jenis", "Type")}</span>
              <select
                value={newView.kind}
                onChange={(e) => setNewView({ ...newView, kind: e.target.value as ProjectViewKind })}
              >
                {PROJECT_VIEW_KIND_VALUES.map((k) => (
                  <option key={k} value={k}>
                    {l(...PROJECT_VIEW_KIND_LABEL[k])}
                  </option>
                ))}
              </select>
            </label>
            {board.canEdit && (
              <label>
                <input
                  type="checkbox"
                  checked={newView.shared}
                  onChange={(e) => setNewView({ ...newView, shared: e.target.checked })}
                />{" "}
                {l("Bagikan ke semua anggota proyek", "Share with everyone on the project")}
              </label>
            )}
            <p className="muted small">
              {l(
                "Filter, grup, dan urutan yang sedang aktif ikut disimpan bila jenisnya sama.",
                "The current filters, grouping and sort are saved when the type matches.",
              )}
            </p>
          </form>
        )}
      </Modal>
    </section>
  );
}
