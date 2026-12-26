"use client";

import { NumberInput } from "../../number-input";
import { TASK_PRIORITY_LABEL } from "@erp/shared";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { formatDate, money } from "../../../lib/format";
import { useI18n } from "../../../lib/i18n";
import type { BoardTask, Field, Person, Stage } from "./types";

/** Popover sederhana: tombol pemicu + panel melayang; tutup dengan Esc atau klik di luar. */
export function Popover({
  label,
  trigger,
  children,
  disabled,
  className,
}: {
  label: string;
  trigger: ReactNode;
  children: (close: () => void) => ReactNode;
  disabled?: boolean;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);
  return (
    <span className={`pop ${className ?? ""}`} ref={ref}>
      <button
        type="button"
        className="pop-trigger"
        aria-label={label}
        aria-expanded={open}
        disabled={disabled}
        onClick={(e) => {
          e.stopPropagation();
          setOpen((o) => !o);
        }}
      >
        {trigger}
      </button>
      {open && (
        <div className="pop-panel" role="dialog" aria-label={label} onClick={(e) => e.stopPropagation()}>
          {children(() => setOpen(false))}
        </div>
      )}
    </span>
  );
}

const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join("");
const hue = (id: string) => [...id].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7);

export function Avatar({ person, size = 24 }: { person: Pick<Person, "id" | "name">; size?: number }) {
  return (
    <span
      className="avatar"
      title={person.name}
      style={{
        width: size,
        height: size,
        // Cukup gelap agar inisial putih terbaca pada semua rona.
        background: `hsl(${hue(person.id)} 55% 30%)`,
        color: "#fff",
        fontSize: size * 0.42,
      }}
    >
      {initials(person.name)}
    </span>
  );
}

export function Avatars({ ids, people, max = 3 }: { ids: string[]; people: Person[]; max?: number }) {
  const { l } = useI18n();
  const list = ids.map((id) => people.find((p) => p.id === id) ?? { id, name: "?" });
  if (!list.length) return <span className="muted avatar-empty">{l("—", "—")}</span>;
  return (
    <span className="avatars" aria-label={list.map((p) => p.name).join(", ")}>
      {list.slice(0, max).map((p) => (
        <Avatar key={p.id} person={p} />
      ))}
      {list.length > max && <span className="avatar more">+{list.length - max}</span>}
    </span>
  );
}

/** Pilih banyak penanggung jawab (anggota proyek dulu). */
export function AssigneeCell({
  value,
  people,
  onChange,
  disabled,
}: {
  value: string[];
  people: Person[];
  onChange: (ids: string[]) => void;
  disabled?: boolean;
}) {
  const { l } = useI18n();
  const [q, setQ] = useState("");
  return (
    <Popover
      label={l("Penanggung jawab", "Assignees")}
      disabled={disabled}
      trigger={<Avatars ids={value} people={people} />}
    >
      {() => (
        <div className="pop-list">
          <input
            autoFocus
            type="search"
            placeholder={l("Cari orang…", "Search people…")}
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
          {people
            .filter((p) => !q || p.name.toLowerCase().includes(q.toLowerCase()))
            .slice(0, 50)
            .map((p) => {
              const on = value.includes(p.id);
              return (
                <label key={p.id} className="pop-option">
                  <input
                    type="checkbox"
                    checked={on}
                    onChange={() => onChange(on ? value.filter((x) => x !== p.id) : [...value, p.id])}
                  />
                  <Avatar person={p} size={20} /> {p.name}
                  {!p.member && <small className="muted"> · {l("bukan anggota", "not a member")}</small>}
                </label>
              );
            })}
        </div>
      )}
    </Popover>
  );
}

export function StatusDot({ stage }: { stage: Pick<Stage, "color" | "name"> | undefined }) {
  return <span className="status-dot" style={{ background: stage?.color ?? "#94a3b8" }} aria-hidden />;
}

export function StatusCell({
  value,
  stages,
  onChange,
  disabled,
}: {
  value: string | null;
  stages: Stage[];
  onChange: (id: string) => void;
  disabled?: boolean;
}) {
  const { l } = useI18n();
  const stage = stages.find((s) => s.id === value);
  return (
    <Popover
      label={l("Status", "Status")}
      disabled={disabled}
      trigger={
        <span className="status-pill" style={{ borderColor: stage?.color }}>
          <StatusDot stage={stage} />
          {stage?.name ?? "—"}
        </span>
      }
    >
      {(close) => (
        <div className="pop-list">
          {stages.map((s) => (
            <button
              key={s.id}
              type="button"
              className={`pop-option${s.id === value ? " on" : ""}`}
              onClick={() => {
                close();
                if (s.id !== value) onChange(s.id);
              }}
            >
              <StatusDot stage={s} /> {s.name}
            </button>
          ))}
        </div>
      )}
    </Popover>
  );
}

const PRIORITY_ICON: Record<string, string> = { urgent: "⚑", high: "⚑", normal: "⚐", low: "⚐" };

export function PriorityCell({
  value,
  onChange,
  disabled,
}: {
  value: string;
  onChange: (v: string) => void;
  disabled?: boolean;
}) {
  const { l } = useI18n();
  const label = TASK_PRIORITY_LABEL[value as keyof typeof TASK_PRIORITY_LABEL];
  return (
    <select
      className={`cell-select prio-${value}`}
      aria-label={l("Prioritas", "Priority")}
      value={value}
      disabled={disabled}
      onChange={(e) => onChange(e.target.value)}
      onClick={(e) => e.stopPropagation()}
      title={label ? l(label[0], label[1]) : value}
    >
      {Object.entries(TASK_PRIORITY_LABEL).map(([k, [id, en]]) => (
        <option key={k} value={k}>
          {PRIORITY_ICON[k]} {l(id, en)}
        </option>
      ))}
    </select>
  );
}

export function DateCell({
  value,
  onChange,
  disabled,
  overdue,
  label,
}: {
  value: string | null;
  onChange: (v: string | null) => void;
  disabled?: boolean;
  overdue?: boolean;
  label: string;
}) {
  return (
    <input
      type="date"
      className={`cell-date${overdue ? " late" : ""}${value ? "" : " empty"}`}
      aria-label={label}
      value={value ?? ""}
      disabled={disabled}
      onClick={(e) => e.stopPropagation()}
      onChange={(e) => onChange(e.target.value || null)}
    />
  );
}

export function TagList({ tags }: { tags: string[] }) {
  return (
    <span className="tags">
      {tags.map((t) => (
        <span key={t} className="tag" style={{ ["--tag" as string]: `hsl(${hue(t.toLowerCase())} 60% 45%)` }}>
          {t}
        </span>
      ))}
    </span>
  );
}

export function TagsCell({
  value,
  allTags,
  onChange,
  disabled,
}: {
  value: string[];
  allTags: string[];
  onChange: (tags: string[]) => void;
  disabled?: boolean;
}) {
  const { l } = useI18n();
  const [draft, setDraft] = useState("");
  const add = (t: string) => {
    const v = t.trim();
    if (v && !value.some((x) => x.toLowerCase() === v.toLowerCase())) onChange([...value, v]);
    setDraft("");
  };
  return (
    <Popover
      label={l("Tag", "Tags")}
      disabled={disabled}
      trigger={value.length ? <TagList tags={value} /> : <span className="muted">+ {l("tag", "tag")}</span>}
    >
      {() => (
        <div className="pop-list">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              add(draft);
            }}
          >
            <input
              autoFocus
              list="task-tags"
              placeholder={l("Tag baru, Enter", "New tag, Enter")}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
            />
          </form>
          <datalist id="task-tags">
            {allTags.map((t) => (
              <option key={t} value={t} />
            ))}
          </datalist>
          {value.map((t) => (
            <button
              key={t}
              type="button"
              className="pop-option"
              onClick={() => onChange(value.filter((x) => x !== t))}
            >
              <TagList tags={[t]} /> <span className="muted">✕</span>
            </button>
          ))}
          {allTags
            .filter((t) => !value.some((x) => x.toLowerCase() === t.toLowerCase()))
            .filter((t) => !draft || t.toLowerCase().includes(draft.toLowerCase()))
            .slice(0, 12)
            .map((t) => (
              <button key={t} type="button" className="pop-option" onClick={() => add(t)}>
                + <TagList tags={[t]} />
              </button>
            ))}
        </div>
      )}
    </Popover>
  );
}

/** Tampilan nilai field kustom (hanya baca). */
export function CustomValueText({
  field,
  value,
  people,
}: {
  field: Field;
  value: unknown;
  people: Person[];
}) {
  const { l, locale } = useI18n();
  if (value == null || value === "") return <span className="muted">—</span>;
  switch (field.fieldType) {
    case "select": {
      const o = field.options.find((x) => x.id === value);
      return (
        <span className="opt" style={{ ["--tag" as string]: o?.color ?? "#64748b" }}>
          {o?.label ?? String(value)}
        </span>
      );
    }
    case "multi_select":
      return (
        <span className="tags">
          {(value as string[]).map((v) => {
            const o = field.options.find((x) => x.id === v);
            return (
              <span key={v} className="opt" style={{ ["--tag" as string]: o?.color ?? "#64748b" }}>
                {o?.label ?? v}
              </span>
            );
          })}
        </span>
      );
    case "checkbox":
      return <span>{value ? "☑" : "☐"}</span>;
    case "date":
      return <span>{formatDate(String(value), locale)}</span>;
    case "currency":
      return <span className="num">{money(Number(value), locale)}</span>;
    case "number":
      return <span className="num">{Number(value).toLocaleString(locale === "id" ? "id-ID" : "en-US")}</span>;
    case "progress":
      return (
        <span className="meter ok" role="img" aria-label={`${value}%`} title={`${value}%`}>
          <span style={{ width: `${Number(value)}%` }} />
        </span>
      );
    case "person":
      return <span>{people.find((p) => p.id === value)?.name ?? l("?", "?")}</span>;
    case "url":
      return (
        <a
          href={String(value)}
          target="_blank"
          rel="noreferrer noopener"
          onClick={(e) => e.stopPropagation()}
        >
          {String(value)
            .replace(/^https?:\/\//, "")
            .slice(0, 40)}
        </a>
      );
    default:
      return <span>{String(value)}</span>;
  }
}

/** Editor nilai field kustom sesuai jenisnya. */
export function CustomValueInput({
  field,
  value,
  people,
  onChange,
  disabled,
}: {
  field: Field;
  value: unknown;
  people: Person[];
  onChange: (v: unknown) => void;
  disabled?: boolean;
}) {
  const [draft, setDraft] = useState(value == null ? "" : String(value));
  useEffect(() => setDraft(value == null ? "" : String(value)), [value]);
  const commit = () => {
    if (draft === (value == null ? "" : String(value))) return;
    onChange(draft === "" ? null : draft);
  };
  const common = {
    "aria-label": field.name,
    disabled,
    onClick: (e: { stopPropagation: () => void }) => e.stopPropagation(),
  };
  switch (field.fieldType) {
    case "select":
      return (
        <select
          className="cell-select"
          {...common}
          value={String(value ?? "")}
          onChange={(e) => onChange(e.target.value || null)}
        >
          <option value="">—</option>
          {field.options.map((o) => (
            <option key={o.id} value={o.id}>
              {o.label}
            </option>
          ))}
        </select>
      );
    case "multi_select": {
      const list = Array.isArray(value) ? (value as string[]) : [];
      return (
        <Popover
          label={field.name}
          disabled={disabled}
          trigger={<CustomValueText field={field} value={list.length ? list : null} people={people} />}
        >
          {() => (
            <div className="pop-list">
              {field.options.map((o) => (
                <label key={o.id} className="pop-option">
                  <input
                    type="checkbox"
                    checked={list.includes(o.id)}
                    onChange={() =>
                      onChange(list.includes(o.id) ? list.filter((x) => x !== o.id) : [...list, o.id])
                    }
                  />
                  {o.label}
                </label>
              ))}
            </div>
          )}
        </Popover>
      );
    }
    case "checkbox":
      return (
        <input type="checkbox" {...common} checked={!!value} onChange={(e) => onChange(e.target.checked)} />
      );
    case "person":
      return (
        <select
          className="cell-select"
          {...common}
          value={String(value ?? "")}
          onChange={(e) => onChange(e.target.value || null)}
        >
          <option value="">—</option>
          {people.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      );
    case "date":
      return (
        <input
          type="date"
          className="cell-date"
          {...common}
          value={String(value ?? "")}
          onChange={(e) => onChange(e.target.value || null)}
        />
      );
    case "number":
    case "currency":
    case "progress":
      return (
        <NumberInput
          className="cell-input num"
          {...common}
          placeholder="—"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === "Enter") (e.target as HTMLInputElement).blur();
          }}
        />
      );
    default:
      return (
        <input
          className="cell-input"
          {...common}
          type={field.fieldType === "url" ? "url" : "text"}
          placeholder="—"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === "Enter") (e.target as HTMLInputElement).blur();
          }}
        />
      );
  }
}

/** Ringkasan kecil di kartu/baris: checklist, subtugas, komentar, blokir. */
export function TaskBadges({ task }: { task: BoardTask }) {
  const { l } = useI18n();
  return (
    <span className="task-badges">
      {task.blocked && (
        <span className="badge danger" title={l("Menunggu tugas lain selesai", "Waiting on other tasks")}>
          ⛔ {l("Diblokir", "Blocked")}
        </span>
      )}
      {task.checklistTotal > 0 && (
        <span
          title={l("Checklist", "Checklist")}
          className={task.checklistDone === task.checklistTotal ? "ok-text" : ""}
        >
          ☑ {task.checklistDone}/{task.checklistTotal}
        </span>
      )}
      {task.subtasks > 0 && <span title={l("Subtugas", "Subtasks")}>↳ {task.subtasks}</span>}
      {task.comments > 0 && <span title={l("Komentar", "Comments")}>💬 {task.comments}</span>}
    </span>
  );
}
