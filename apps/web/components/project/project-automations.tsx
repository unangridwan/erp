"use client";

import {
  NOTIFY_TARGETS,
  NOTIFY_TARGET_LABEL,
  PROJECT_AUTOMATION_ACTIONS,
  PROJECT_AUTOMATION_ACTION_LABEL,
  PROJECT_AUTOMATION_TRIGGERS,
  PROJECT_AUTOMATION_TRIGGER_LABEL,
  TASK_PRIORITY_LABEL,
  type ProjectAutomation,
  type ProjectAutomationAction,
  type ProjectAutomationActionType,
} from "@erp/shared";
import { useCallback, useEffect, useState } from "react";
import { api } from "../../lib/api";
import { formatDate } from "../../lib/format";
import { useI18n } from "../../lib/i18n";
import { ask, toast } from "../feedback";
import { errorText } from "./common";
import type { Board } from "./views/types";

interface Rule extends ProjectAutomation {
  id: string;
  runCount: number;
  lastRunAt: string | null;
}

const PRIORITIES = Object.keys(TASK_PRIORITY_LABEL) as (keyof typeof TASK_PRIORITY_LABEL)[];

/** Aksi baru dengan nilai awal yang valid untuk jenisnya. */
function blankAction(type: ProjectAutomationActionType, board: Board): ProjectAutomationAction {
  switch (type) {
    case "set_status":
      return { type, stageId: board.stages.find((s) => s.isDone)?.id ?? board.stages[0]?.id ?? "" };
    case "assign":
      return { type, employeeIds: [], mode: "add" };
    case "set_priority":
      return { type, priority: "urgent" };
    case "add_tags":
      return { type, tags: [] };
    case "add_watchers":
      return { type, userIds: [] };
    case "set_deadline":
      return { type, days: 3 };
    case "notify":
      return { type, to: ["assignees"], message: "" };
  }
}

const blankRule = (board: Board): ProjectAutomation => ({
  name: "",
  active: true,
  trigger: { type: "status_changed", stageId: null, days: null },
  conditions: {},
  actions: [blankAction("assign", board)],
});

/** Tab Otomasi proyek: daftar aturan "Ketika … maka …" dan formnya. */
export function ProjectAutomations({ projectId }: { projectId: string }) {
  const { l, locale } = useI18n();
  const lang = locale === "id" ? 0 : 1;
  const [rules, setRules] = useState<Rule[] | null>(null);
  const [canManage, setCanManage] = useState(false);
  const [board, setBoard] = useState<Board | null>(null);
  const [editing, setEditing] = useState<{ id: string | null; rule: ProjectAutomation } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    () =>
      api<{ rules: Rule[]; canManage: boolean }>(`/projects/${projectId}/automations`).then(
        (r) => {
          setRules(r.rules);
          setCanManage(r.canManage);
        },
        (e) => setError(errorText(e)),
      ),
    [projectId],
  );
  useEffect(() => {
    void load();
    api<Board>(`/projects/${projectId}/tasks`).then(setBoard, (e) => setError(errorText(e)));
  }, [load, projectId]);

  const save = async (rule: ProjectAutomation, id: string | null) => {
    try {
      await api(id ? `/project-automations/${id}` : `/projects/${projectId}/automations`, {
        method: id ? "PATCH" : "POST",
        body: rule,
      });
      setEditing(null);
      toast.success(l("Otomasi disimpan", "Automation saved"));
      await load();
    } catch (e) {
      toast.error(errorText(e));
    }
  };

  if (error)
    return (
      <p className="error" role="alert">
        {error}
      </p>
    );
  if (!rules || !board) return <p className="muted">{l("Memuat…", "Loading…")}</p>;

  const stageName = (id?: string | null) => board.stages.find((s) => s.id === id)?.name ?? "—";
  const personName = (id: string) => board.people.find((p) => p.id === id)?.name ?? "?";
  const userName = (id: string) => board.people.find((p) => p.userId === id)?.name ?? "?";

  const describeTrigger = (r: ProjectAutomation) => {
    const base = PROJECT_AUTOMATION_TRIGGER_LABEL[r.trigger.type][lang];
    if (r.trigger.type === "status_changed" && r.trigger.stageId)
      return `${base} → ${stageName(r.trigger.stageId)}`;
    if (r.trigger.type === "due_soon")
      return `${base} (${r.trigger.days ?? 0} ${l("hari sebelumnya", "days before")})`;
    return base;
  };
  const describeAction = (a: ProjectAutomationAction) => {
    const base = PROJECT_AUTOMATION_ACTION_LABEL[a.type][lang];
    switch (a.type) {
      case "set_status":
        return `${base}: ${stageName(a.stageId)}`;
      case "assign":
        return `${base}: ${a.employeeIds.map(personName).join(", ")}`;
      case "set_priority":
        return `${base}: ${TASK_PRIORITY_LABEL[a.priority][lang]}`;
      case "add_tags":
        return `${base}: ${a.tags.join(", ")}`;
      case "add_watchers":
        return `${base}: ${a.userIds.map(userName).join(", ")}`;
      case "set_deadline":
        return `${base}: +${a.days} ${l("hari", "days")}`;
      case "notify":
        return `${base} → ${a.to.map((t) => NOTIFY_TARGET_LABEL[t][lang]).join(", ")}`;
    }
  };

  return (
    <div className="stack">
      <p className="muted">
        {l(
          "Aturan otomatis untuk tugas proyek ini: ketika sesuatu terjadi, sistem menjalankan aksinya.",
          "Automatic rules for this project's tasks: when something happens, the system runs the actions.",
        )}
      </p>
      {canManage && !editing && (
        <div>
          <button
            type="button"
            className="primary"
            onClick={() => setEditing({ id: null, rule: blankRule(board) })}
          >
            {l("+ Otomasi baru", "+ New automation")}
          </button>
        </div>
      )}
      {editing && (
        <RuleForm
          board={board}
          initial={editing.rule}
          onCancel={() => setEditing(null)}
          onSave={(r) => void save(r, editing.id)}
        />
      )}
      {rules.length === 0 && !editing && (
        <p className="muted">{l("Belum ada otomasi.", "No automations yet.")}</p>
      )}
      <ul className="automation-list">
        {rules.map((r) => (
          <li key={r.id} className={r.active ? "" : "inactive"}>
            <div className="automation-main">
              <strong>{r.name}</strong>
              <div>
                <span className="badge">{l("Ketika", "When")}</span> {describeTrigger(r)}
                {(r.conditions.priorities?.length || r.conditions.tags?.length) && (
                  <span className="muted">
                    {" · "}
                    {l("jika", "if")}{" "}
                    {[
                      ...(r.conditions.priorities ?? []).map((p) => TASK_PRIORITY_LABEL[p][lang]),
                      ...(r.conditions.tags ?? []).map((t) => `#${t}`),
                    ].join(", ")}
                  </span>
                )}
              </div>
              <div>
                <span className="badge ok">{l("Maka", "Then")}</span>{" "}
                {r.actions.map(describeAction).join(" · ")}
              </div>
              <small className="muted">
                {l(`Dijalankan ${r.runCount}×`, `Ran ${r.runCount}×`)}
                {r.lastRunAt && ` · ${l("terakhir", "last")} ${formatDate(r.lastRunAt.slice(0, 10), locale)}`}
              </small>
            </div>
            {canManage && (
              <div className="automation-actions">
                <label className="check">
                  <input
                    type="checkbox"
                    checked={r.active}
                    onChange={() => void save({ ...r, active: !r.active }, r.id)}
                  />{" "}
                  {l("Aktif", "Active")}
                </label>
                <button
                  type="button"
                  className="link"
                  onClick={() =>
                    setEditing({
                      id: r.id,
                      rule: {
                        name: r.name,
                        active: r.active,
                        trigger: r.trigger,
                        conditions: r.conditions,
                        actions: r.actions,
                      },
                    })
                  }
                >
                  {l("Ubah", "Edit")}
                </button>
                <button
                  type="button"
                  className="link danger"
                  onClick={async () => {
                    if (
                      !(await ask({
                        message: l(`Hapus otomasi "${r.name}"?`, `Delete "${r.name}"?`),
                        danger: true,
                      }))
                    )
                      return;
                    try {
                      await api(`/project-automations/${r.id}`, { method: "DELETE" });
                      await load();
                    } catch (e) {
                      toast.error(errorText(e));
                    }
                  }}
                >
                  {l("Hapus", "Delete")}
                </button>
              </div>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

function RuleForm({
  board,
  initial,
  onSave,
  onCancel,
}: {
  board: Board;
  initial: ProjectAutomation;
  onSave: (r: ProjectAutomation) => void;
  onCancel: () => void;
}) {
  const { l, locale } = useI18n();
  const lang = locale === "id" ? 0 : 1;
  const [r, setR] = useState<ProjectAutomation>(initial);
  const [tagText, setTagText] = useState((initial.conditions.tags ?? []).join(", "));
  const users = board.people.filter((p) => p.userId);
  const setAction = (i: number, a: ProjectAutomationAction) =>
    setR((x) => ({ ...x, actions: x.actions.map((y, j) => (j === i ? a : y)) }));
  const toggle = <T,>(list: T[], v: T) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);

  return (
    <form
      className="automation-form stack"
      onSubmit={(e) => {
        e.preventDefault();
        const tags = tagText
          .split(",")
          .map((t) => t.trim())
          .filter(Boolean);
        onSave({ ...r, conditions: { ...r.conditions, tags: tags.length ? tags : undefined } });
      }}
    >
      <label className="field">
        <span>{l("Nama aturan", "Rule name")}</span>
        <input
          required
          maxLength={120}
          value={r.name}
          onChange={(e) => setR({ ...r, name: e.target.value })}
          placeholder={l("mis. Ditinjau → tugaskan ke manajer", "e.g. Review → assign to manager")}
        />
      </label>
      <fieldset>
        <legend>{l("Ketika", "When")}</legend>
        <div className="inline-panel">
          <label className="field">
            <span>{l("Pemicu", "Trigger")}</span>
            <select
              value={r.trigger.type}
              onChange={(e) =>
                setR({
                  ...r,
                  trigger: {
                    type: e.target.value as ProjectAutomation["trigger"]["type"],
                    stageId: null,
                    days: e.target.value === "due_soon" ? 1 : null,
                  },
                })
              }
            >
              {PROJECT_AUTOMATION_TRIGGERS.map((t) => (
                <option key={t} value={t}>
                  {PROJECT_AUTOMATION_TRIGGER_LABEL[t][lang]}
                </option>
              ))}
            </select>
          </label>
          {r.trigger.type === "status_changed" && (
            <label className="field">
              <span>{l("Ke status", "To status")}</span>
              <select
                value={r.trigger.stageId ?? ""}
                onChange={(e) => setR({ ...r, trigger: { ...r.trigger, stageId: e.target.value || null } })}
              >
                <option value="">{l("Status apa pun", "Any status")}</option>
                {board.stages.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          {r.trigger.type === "due_soon" && (
            <label className="field">
              <span>{l("Hari sebelum tenggat", "Days before due")}</span>
              <input
                type="number"
                min={0}
                max={60}
                value={r.trigger.days ?? 0}
                onChange={(e) => setR({ ...r, trigger: { ...r.trigger, days: Number(e.target.value) || 0 } })}
              />
            </label>
          )}
        </div>
        <div className="inline-panel">
          <div className="field">
            <span>{l("Hanya prioritas (opsional)", "Only priorities (optional)")}</span>
            <div className="chip-group">
              {PRIORITIES.map((p) => (
                <label key={p} className="check">
                  <input
                    type="checkbox"
                    checked={r.conditions.priorities?.includes(p) ?? false}
                    onChange={() =>
                      setR({
                        ...r,
                        conditions: { ...r.conditions, priorities: toggle(r.conditions.priorities ?? [], p) },
                      })
                    }
                  />{" "}
                  {TASK_PRIORITY_LABEL[p][lang]}
                </label>
              ))}
            </div>
          </div>
          <label className="field">
            <span>
              {l("Hanya bertag (opsional, pisahkan koma)", "Only with tags (optional, comma-separated)")}
            </span>
            <input value={tagText} onChange={(e) => setTagText(e.target.value)} />
          </label>
        </div>
      </fieldset>
      <fieldset>
        <legend>{l("Maka", "Then")}</legend>
        {r.actions.map((a, i) => (
          <div key={i} className="automation-action">
            <select
              aria-label={l("Aksi", "Action")}
              value={a.type}
              onChange={(e) =>
                setAction(i, blankAction(e.target.value as ProjectAutomationActionType, board))
              }
            >
              {PROJECT_AUTOMATION_ACTIONS.map((t) => (
                <option key={t} value={t}>
                  {PROJECT_AUTOMATION_ACTION_LABEL[t][lang]}
                </option>
              ))}
            </select>
            {a.type === "set_status" && (
              <select
                aria-label={l("Status", "Status")}
                value={a.stageId}
                onChange={(e) => setAction(i, { ...a, stageId: e.target.value })}
              >
                {board.stages.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            )}
            {a.type === "assign" && (
              <>
                <div className="chip-group">
                  {board.people
                    .filter((p) => p.member)
                    .map((p) => (
                      <label key={p.id} className="check">
                        <input
                          type="checkbox"
                          checked={a.employeeIds.includes(p.id)}
                          onChange={() => setAction(i, { ...a, employeeIds: toggle(a.employeeIds, p.id) })}
                        />{" "}
                        {p.name}
                      </label>
                    ))}
                </div>
                <select
                  aria-label={l("Cara", "Mode")}
                  value={a.mode}
                  onChange={(e) => setAction(i, { ...a, mode: e.target.value as "add" | "replace" })}
                >
                  <option value="add">{l("Tambahkan", "Add")}</option>
                  <option value="replace">{l("Ganti semua", "Replace all")}</option>
                </select>
              </>
            )}
            {a.type === "set_priority" && (
              <select
                aria-label={l("Prioritas", "Priority")}
                value={a.priority}
                onChange={(e) => setAction(i, { ...a, priority: e.target.value as typeof a.priority })}
              >
                {PRIORITIES.map((p) => (
                  <option key={p} value={p}>
                    {TASK_PRIORITY_LABEL[p][lang]}
                  </option>
                ))}
              </select>
            )}
            {a.type === "add_tags" && (
              <input
                aria-label={l("Tag", "Tags")}
                placeholder={l("tag1, tag2", "tag1, tag2")}
                defaultValue={a.tags.join(", ")}
                onBlur={(e) =>
                  setAction(i, {
                    ...a,
                    tags: e.target.value
                      .split(",")
                      .map((t) => t.trim())
                      .filter(Boolean),
                  })
                }
              />
            )}
            {a.type === "add_watchers" && (
              <div className="chip-group">
                {users.map((p) => (
                  <label key={p.id} className="check">
                    <input
                      type="checkbox"
                      checked={a.userIds.includes(p.userId!)}
                      onChange={() => setAction(i, { ...a, userIds: toggle(a.userIds, p.userId!) })}
                    />{" "}
                    {p.name}
                  </label>
                ))}
              </div>
            )}
            {a.type === "set_deadline" && (
              <label className="check">
                +
                <input
                  type="number"
                  min={0}
                  max={365}
                  value={a.days}
                  aria-label={l("Hari", "Days")}
                  onChange={(e) => setAction(i, { ...a, days: Number(e.target.value) || 0 })}
                />{" "}
                {l("hari dari pemicu", "days after trigger")}
              </label>
            )}
            {a.type === "notify" && (
              <>
                <div className="chip-group">
                  {NOTIFY_TARGETS.map((t) => (
                    <label key={t} className="check">
                      <input
                        type="checkbox"
                        checked={a.to.includes(t)}
                        onChange={() => setAction(i, { ...a, to: toggle(a.to, t) })}
                      />{" "}
                      {NOTIFY_TARGET_LABEL[t][lang]}
                    </label>
                  ))}
                </div>
                <input
                  aria-label={l("Pesan", "Message")}
                  placeholder={l("Pesan notifikasi", "Notification message")}
                  maxLength={300}
                  value={a.message}
                  onChange={(e) => setAction(i, { ...a, message: e.target.value })}
                />
              </>
            )}
            {r.actions.length > 1 && (
              <button
                type="button"
                className="link"
                aria-label={l("Hapus aksi", "Remove action")}
                onClick={() => setR({ ...r, actions: r.actions.filter((_, j) => j !== i) })}
              >
                ✕
              </button>
            )}
          </div>
        ))}
        {r.actions.length < 10 && (
          <button
            type="button"
            className="link"
            onClick={() => setR({ ...r, actions: [...r.actions, blankAction("notify", board)] })}
          >
            {l("+ Aksi", "+ Action")}
          </button>
        )}
      </fieldset>
      <div className="form-actions">
        <button className="primary">{l("Simpan", "Save")}</button>
        <button type="button" className="link" onClick={onCancel}>
          {l("Batal", "Cancel")}
        </button>
      </div>
    </form>
  );
}
