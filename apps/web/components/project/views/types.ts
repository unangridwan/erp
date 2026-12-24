import type { Recurrence, ProjectFieldType, ProjectViewKind, ViewConfig, ViewTask } from "@erp/shared";

export interface Stage {
  id: string;
  name: string;
  color: string;
  category: "todo" | "active" | "done";
  isDone: boolean;
  fold: boolean;
  sequence: number;
  projectId: string | null;
}

export interface Field {
  id: string;
  name: string;
  fieldType: ProjectFieldType;
  options: { id: string; label: string; color?: string }[];
  sequence: number;
}

export interface SavedView {
  id: string;
  name: string;
  kind: ProjectViewKind;
  config: Partial<ViewConfig>;
  shared: boolean;
  userId: string | null;
}

export interface Person {
  id: string;
  name: string;
  userId: string | null;
  member: boolean;
}

export interface BoardTask extends ViewTask {
  projectId: string;
  projectCode?: string;
  projectName?: string;
  assigneeId: string | null;
  estimateHours: string | null;
  description: string | null;
  hours: number;
  checklistTotal: number;
  checklistDone: number;
  subtasks: number;
  comments: number;
  blocked: boolean;
  blockedBy: string[];
  blocking: string[];
  doneAt: string | null;
  createdAt: string;
  recurrence?: Recurrence | null;
  visibleToGuest?: boolean;
}

export interface Board {
  stages: Stage[];
  customStages: boolean;
  tasks: BoardTask[];
  fields: Field[];
  views: SavedView[];
  people: Person[];
  canEdit: boolean;
  canManage: boolean;
  me: string | null;
}

/** Perubahan sebagian yang dikirim ke PATCH /project-tasks/:id. */
export type TaskPatch = Partial<{
  name: string;
  stageId: string;
  parentId: string | null;
  assigneeIds: string[];
  priority: string;
  dateStart: string | null;
  dateDeadline: string | null;
  estimateHours: string | null;
  description: string | null;
  descriptionDoc: unknown;
  tags: string[];
  customValues: Record<string, unknown>;
  recurrence: Recurrence | null;
  visibleToGuest: boolean;
  force: boolean;
}>;
