import { DEADLINE_BUCKET_LABEL, TASK_PRIORITY_LABEL } from "@erp/shared";
import type { Board, TaskPatch } from "./types";

type L = (id: string, en: string) => string;

const PRIORITY_COLOR: Record<string, string> = {
  urgent: "#dc2626",
  high: "#ea580c",
  normal: "#2563eb",
  low: "#94a3b8",
};

/** Label & warna judul grup untuk kunci grup tertentu. */
export function groupLabel(
  groupBy: string,
  key: string,
  board: Board,
  l: L,
): { text: string; color?: string } {
  if (groupBy === "stage") {
    const s = board.stages.find((x) => x.id === key);
    return s ? { text: s.name, color: s.color } : { text: l("Tanpa status", "No status") };
  }
  if (groupBy === "priority") {
    const p = TASK_PRIORITY_LABEL[key as keyof typeof TASK_PRIORITY_LABEL];
    return { text: p ? l(p[0], p[1]) : key, color: PRIORITY_COLOR[key] };
  }
  if (groupBy === "dateDeadline") {
    const b = DEADLINE_BUCKET_LABEL[key as keyof typeof DEADLINE_BUCKET_LABEL];
    return { text: b ? l(b[0], b[1]) : key, color: key === "overdue" ? "#dc2626" : undefined };
  }
  if (!key)
    return { text: groupBy === "assignee" ? l("Belum ditugaskan", "Unassigned") : l("Kosong", "Empty") };
  if (groupBy === "assignee") return { text: board.people.find((p) => p.id === key)?.name ?? "?" };
  if (groupBy === "tags") return { text: `#${key}` };
  if (groupBy.startsWith("cf:")) {
    const f = board.fields.find((x) => x.id === groupBy.slice(3));
    const o = f?.options.find((x) => x.id === key);
    if (o) return { text: o.label, color: o.color };
    if (f?.fieldType === "person") return { text: board.people.find((p) => p.id === key)?.name ?? key };
    if (f?.fieldType === "checkbox") return { text: key === "true" ? "☑" : "☐" };
  }
  return { text: key };
}

/**
 * Nilai yang diterapkan ke tugas saat dibuat di / dipindah ke grup tertentu (mis. kolom papan "Tinggi" → prioritas
 * tinggi). null bila grup tidak bisa diisi dengan memindah (mis. tenggat "Terlambat").
 */
export function groupPatch(groupBy: string, key: string, board: Board): TaskPatch {
  switch (groupBy) {
    case "stage":
      return key ? { stageId: key } : {};
    case "priority":
      return { priority: key };
    case "assignee":
      return { assigneeIds: key ? [key] : [] };
    case "tags":
      return { tags: key ? [key] : [] };
    default:
      if (groupBy.startsWith("cf:")) {
        const f = board.fields.find((x) => x.id === groupBy.slice(3));
        if (!f || f.fieldType === "multi_select" || f.fieldType === "checkbox") return {};
        return { customValues: { [f.id]: key || null } };
      }
      return {};
  }
}

/** Grup yang mendukung seret antar kolom/grup. */
export const DRAGGABLE_GROUPS = (groupBy: string) =>
  groupBy === "stage" || groupBy === "priority" || groupBy === "assignee" || /^cf:/.test(groupBy);
