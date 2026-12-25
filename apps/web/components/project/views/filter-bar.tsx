"use client";

import { TASK_PRIORITY_LABEL, type FilterOperator, type TaskFilter, type ViewConfig } from "@erp/shared";
import { useI18n } from "../../../lib/i18n";
import { Popover } from "./cells";
import type { Board } from "./types";
import { NumberInput } from "../../number-input";

type L = (id: string, en: string) => string;
type Kind = "text" | "enum" | "multi" | "date" | "bool" | "number";

interface FieldDef {
  key: string;
  label: string;
  kind: Kind;
  options?: { value: string; label: string }[];
}

/** Field yang bisa disaring di proyek ini (bawaan + field kustom). */
export function filterFields(board: Board, l: L): FieldDef[] {
  const people = [
    { value: "@me", label: l("Saya", "Me") },
    ...board.people.map((p) => ({ value: p.id, label: p.name })),
  ];
  const tags = [...new Set(board.tasks.flatMap((t) => t.tags))].sort().map((t) => ({ value: t, label: t }));
  return [
    { key: "name", label: l("Nama", "Name"), kind: "text" },
    {
      key: "stage",
      label: l("Status", "Status"),
      kind: "enum",
      options: board.stages.map((s) => ({ value: s.id, label: s.name })),
    },
    { key: "assignee", label: l("Penanggung jawab", "Assignee"), kind: "multi", options: people },
    {
      key: "priority",
      label: l("Prioritas", "Priority"),
      kind: "enum",
      options: Object.entries(TASK_PRIORITY_LABEL).map(([k, [id, en]]) => ({ value: k, label: l(id, en) })),
    },
    { key: "tags", label: l("Tag", "Tags"), kind: "multi", options: tags },
    { key: "dateStart", label: l("Mulai", "Start"), kind: "date" },
    { key: "dateDeadline", label: l("Tenggat", "Due"), kind: "date" },
    { key: "done", label: l("Selesai", "Done"), kind: "bool" },
    ...board.fields.map((f): FieldDef => {
      const cf = `cf:${f.id}`;
      if (f.fieldType === "select" || f.fieldType === "multi_select")
        return {
          key: cf,
          label: f.name,
          kind: f.fieldType === "select" ? "enum" : "multi",
          options: f.options.map((o) => ({ value: o.id, label: o.label })),
        };
      if (f.fieldType === "person") return { key: cf, label: f.name, kind: "enum", options: people.slice(1) };
      if (f.fieldType === "date") return { key: cf, label: f.name, kind: "date" };
      if (f.fieldType === "checkbox") return { key: cf, label: f.name, kind: "bool" };
      if (f.fieldType === "number" || f.fieldType === "currency" || f.fieldType === "progress")
        return { key: cf, label: f.name, kind: "number" };
      return { key: cf, label: f.name, kind: "text" };
    }),
  ];
}

const OPS: Record<Kind, FilterOperator[]> = {
  text: ["contains", "not_contains", "empty", "not_empty"],
  enum: ["is", "is_not", "empty", "not_empty"],
  multi: ["is", "is_not", "empty", "not_empty"],
  date: ["before", "after", "on", "empty", "not_empty"],
  bool: ["is"],
  number: ["after", "before", "on", "empty", "not_empty"],
};

function opLabel(op: FilterOperator, kind: Kind, l: L): string {
  if (kind === "number") return { after: ">", before: "<", on: "=" }[op as "after"] ?? opLabel(op, "text", l);
  const map: Record<FilterOperator, [string, string]> = {
    is: ["adalah", "is"],
    is_not: ["bukan", "is not"],
    contains: ["memuat", "contains"],
    not_contains: ["tidak memuat", "does not contain"],
    before: ["sebelum", "before"],
    after: ["sesudah", "after"],
    on: ["pada", "on"],
    empty: ["kosong", "is empty"],
    not_empty: ["terisi", "is not empty"],
  };
  return l(...map[op]);
}

const GROUPS = (board: Board, l: L) => [
  { value: "none", label: l("Tanpa grup", "No grouping") },
  { value: "stage", label: l("Status", "Status") },
  { value: "assignee", label: l("Penanggung jawab", "Assignee") },
  { value: "priority", label: l("Prioritas", "Priority") },
  { value: "tags", label: l("Tag", "Tag") },
  { value: "dateDeadline", label: l("Tenggat", "Due date") },
  ...board.fields
    .filter((f) => f.fieldType === "select" || f.fieldType === "person" || f.fieldType === "checkbox")
    .map((f) => ({ value: `cf:${f.id}`, label: f.name })),
];

const SORTS = (board: Board, l: L) => [
  { value: "sequence", label: l("Urutan manual", "Manual order") },
  { value: "name", label: l("Nama", "Name") },
  { value: "stage", label: l("Status", "Status") },
  { value: "priority", label: l("Prioritas", "Priority") },
  { value: "dateDeadline", label: l("Tenggat", "Due date") },
  { value: "dateStart", label: l("Mulai", "Start") },
  { value: "estimateHours", label: l("Estimasi", "Estimate") },
  { value: "createdAt", label: l("Dibuat", "Created") },
  ...board.fields
    .filter((f) => f.fieldType !== "multi_select")
    .map((f) => ({ value: `cf:${f.id}`, label: f.name })),
];

/** Bilah view: cari, filter (AND/OR), grup, urutan, tampilkan selesai/subtugas, kolom tabel, batas WIP. */
export function FilterBar({
  board,
  kind,
  config,
  onChange,
  columns,
}: {
  board: Board;
  kind: string;
  config: ViewConfig;
  onChange: (c: ViewConfig) => void;
  columns: { key: string; label: string }[];
}) {
  const { l } = useI18n();
  const fields = filterFields(board, l);
  const set = (p: Partial<ViewConfig>) => onChange({ ...config, ...p });
  const setFilter = (i: number, f: TaskFilter) =>
    set({ filters: config.filters.map((x, j) => (j === i ? f : x)) });

  const valueEditor = (f: TaskFilter, i: number) => {
    const def = fields.find((d) => d.key === f.field);
    if (!def || f.op === "empty" || f.op === "not_empty") return null;
    if (def.kind === "bool")
      return (
        <select
          aria-label={l("Nilai", "Value")}
          value={String(f.value ?? true)}
          onChange={(e) => setFilter(i, { ...f, value: e.target.value === "true" })}
        >
          <option value="true">{l("Ya", "Yes")}</option>
          <option value="false">{l("Tidak", "No")}</option>
        </select>
      );
    if (def.kind === "enum" || def.kind === "multi") {
      const list = Array.isArray(f.value) ? f.value : f.value == null ? [] : [String(f.value)];
      return (
        <select
          aria-label={l("Nilai", "Value")}
          value={list[0] ?? ""}
          onChange={(e) => setFilter(i, { ...f, value: e.target.value ? [e.target.value] : [] })}
        >
          <option value="">{l("— pilih —", "— choose —")}</option>
          {def.options?.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      );
    }
    if (def.kind === "date")
      return (
        <span className="filter-date">
          <select
            aria-label={l("Acuan tanggal", "Date reference")}
            value={f.value === "@today" ? "@today" : "date"}
            onChange={(e) => setFilter(i, { ...f, value: e.target.value === "@today" ? "@today" : "" })}
          >
            <option value="@today">{l("hari ini", "today")}</option>
            <option value="date">{l("tanggal…", "date…")}</option>
          </select>
          {f.value !== "@today" && (
            <input
              type="date"
              aria-label={l("Tanggal", "Date")}
              value={String(f.value ?? "")}
              onChange={(e) => setFilter(i, { ...f, value: e.target.value })}
            />
          )}
        </span>
      );
    if (def.kind === "number")
      return (
        <NumberInput
          aria-label={l("Nilai", "Value")}
          value={String(f.value ?? "")}
          onChange={(e) => setFilter(i, { ...f, value: Number(e.target.value) || 0 })}
        />
      );
    return (
      <input
        aria-label={l("Nilai", "Value")}
        value={String(f.value ?? "")}
        onChange={(e) => setFilter(i, { ...f, value: e.target.value })}
      />
    );
  };

  return (
    <div className="view-bar">
      <input
        type="search"
        className="view-search"
        aria-label={l("Cari tugas", "Search tasks")}
        placeholder={l("Cari tugas…", "Search tasks…")}
        value={config.search}
        onChange={(e) => set({ search: e.target.value })}
      />
      <Popover
        label={l("Filter", "Filter")}
        trigger={
          <span className={config.filters.length ? "chip on" : "chip"}>
            ⛃ {l("Filter", "Filter")}
            {config.filters.length ? ` · ${config.filters.length}` : ""}
          </span>
        }
      >
        {() => (
          <div className="filter-panel">
            {config.filters.length > 1 && (
              <label>
                {l("Cocokkan", "Match")}{" "}
                <select value={config.match} onChange={(e) => set({ match: e.target.value as "and" | "or" })}>
                  <option value="and">{l("semua (DAN)", "all (AND)")}</option>
                  <option value="or">{l("salah satu (ATAU)", "any (OR)")}</option>
                </select>
              </label>
            )}
            {config.filters.map((f, i) => {
              const def = fields.find((d) => d.key === f.field) ?? fields[0]!;
              return (
                <div key={i} className="filter-row">
                  <select
                    aria-label={l("Field", "Field")}
                    value={f.field}
                    onChange={(e) => {
                      const nd = fields.find((d) => d.key === e.target.value)!;
                      setFilter(i, {
                        field: nd.key,
                        op: OPS[nd.kind][0]!,
                        value: nd.kind === "bool" ? true : undefined,
                      });
                    }}
                  >
                    {fields.map((d) => (
                      <option key={d.key} value={d.key}>
                        {d.label}
                      </option>
                    ))}
                  </select>
                  <select
                    aria-label={l("Operator", "Operator")}
                    value={f.op}
                    onChange={(e) => setFilter(i, { ...f, op: e.target.value as FilterOperator })}
                  >
                    {OPS[def.kind].map((op) => (
                      <option key={op} value={op}>
                        {opLabel(op, def.kind, l)}
                      </option>
                    ))}
                  </select>
                  {valueEditor(f, i)}
                  <button
                    type="button"
                    className="link"
                    aria-label={l("Hapus filter", "Remove filter")}
                    onClick={() => set({ filters: config.filters.filter((_, j) => j !== i) })}
                  >
                    ✕
                  </button>
                </div>
              );
            })}
            <button
              type="button"
              className="link"
              onClick={() =>
                set({ filters: [...config.filters, { field: "assignee", op: "is", value: ["@me"] }] })
              }
            >
              + {l("Tambah filter", "Add filter")}
            </button>
          </div>
        )}
      </Popover>
      {kind !== "table" && (
        <label className="chip">
          {l("Grup", "Group")}{" "}
          <select
            aria-label={l("Grup berdasarkan", "Group by")}
            value={config.groupBy}
            onChange={(e) => set({ groupBy: e.target.value })}
          >
            {GROUPS(board, l)
              .filter((g) => kind !== "board" || g.value !== "none")
              .map((g) => (
                <option key={g.value} value={g.value}>
                  {g.label}
                </option>
              ))}
          </select>
        </label>
      )}
      <label className="chip">
        {l("Urut", "Sort")}{" "}
        <select
          aria-label={l("Urutkan berdasarkan", "Sort by")}
          value={config.sortBy}
          onChange={(e) => set({ sortBy: e.target.value })}
        >
          {SORTS(board, l).map((s) => (
            <option key={s.value} value={s.value}>
              {s.label}
            </option>
          ))}
        </select>
        <button
          type="button"
          className="link"
          aria-label={config.sortDir === "asc" ? l("Urut naik", "Ascending") : l("Urut turun", "Descending")}
          onClick={() => set({ sortDir: config.sortDir === "asc" ? "desc" : "asc" })}
        >
          {config.sortDir === "asc" ? "↑" : "↓"}
        </button>
      </label>
      <label className="chip">
        <input
          type="checkbox"
          checked={config.showDone}
          onChange={(e) => set({ showDone: e.target.checked })}
        />{" "}
        {l("Selesai", "Done")}
      </label>
      <label className="chip">
        <input
          type="checkbox"
          checked={config.showSubtasks}
          onChange={(e) => set({ showSubtasks: e.target.checked })}
        />{" "}
        {l("Subtugas", "Subtasks")}
      </label>
      {(kind === "table" || kind === "list") && (
        <Popover
          label={l("Kolom", "Columns")}
          trigger={<span className="chip">▥ {l("Kolom", "Columns")}</span>}
        >
          {() => (
            <div className="pop-list">
              {columns.map((c) => {
                const current = config.columns.length ? config.columns : null;
                const on = current ? current.includes(c.key) : true;
                return (
                  <label key={c.key} className="pop-option">
                    <input
                      type="checkbox"
                      checked={on}
                      onChange={() => {
                        const base = current ?? columns.map((x) => x.key);
                        set({
                          columns: on
                            ? base.filter((k) => k !== c.key)
                            : columns.map((x) => x.key).filter((k) => k === c.key || base.includes(k)),
                        });
                      }}
                    />
                    {c.label}
                  </label>
                );
              })}
            </div>
          )}
        </Popover>
      )}
      {kind === "board" && config.groupBy === "stage" && (
        <Popover label={l("Batas WIP", "WIP limits")} trigger={<span className="chip">WIP</span>}>
          {() => (
            <div className="pop-list">
              <small className="muted">
                {l("Batas jumlah tugas per status (0 = tanpa batas)", "Max tasks per status (0 = none)")}
              </small>
              {board.stages
                .filter((s) => !s.isDone)
                .map((s) => (
                  <label key={s.id} className="pop-option">
                    <span style={{ flex: 1 }}>{s.name}</span>
                    <NumberInput
                      className="num"
                      style={{ width: 60 }}
                      inputMode="numeric"
                      value={config.wipLimits[s.id] ?? ""}
                      onChange={(e) => {
                        const n = Math.max(0, Math.min(999, Number(e.target.value) || 0));
                        const w = { ...config.wipLimits };
                        if (n) w[s.id] = n;
                        else delete w[s.id];
                        set({ wipLimits: w });
                      }}
                    />
                  </label>
                ))}
            </div>
          )}
        </Popover>
      )}
    </div>
  );
}
