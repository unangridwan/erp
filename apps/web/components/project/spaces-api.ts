"use client";

import type { ProjectRole } from "@erp/shared";
import { useCallback, useEffect, useState } from "react";
import { api } from "../../lib/api";

export interface SpaceRow {
  id: string;
  name: string;
  icon: string | null;
  color: string;
  privacy: "company" | "private";
  isDefault: boolean;
  role: number;
}
export interface FolderRow {
  id: string;
  spaceId: string;
  name: string;
}
export interface TreeProject {
  id: string;
  code: string;
  name: string;
  state: string;
  privacy: "space" | "private";
  /** Null = dibagikan ke saya dari ruang yang tidak terlihat. */
  spaceId: string | null;
  folderId: string | null;
  favorite: boolean;
}
export interface ProjectTree {
  spaces: SpaceRow[];
  folders: FolderRow[];
  projects: TreeProject[];
}
export interface AccessUser {
  userId: string;
  name: string;
  email: string;
  role: ProjectRole;
}
export interface SpaceDetail extends SpaceRow {
  members: AccessUser[];
  folders: { id: string; name: string }[];
  canEdit: boolean;
  canManage: boolean;
  summary: { projects: number; open: number; overdue: number; doneWeek: number };
}

const CHANGED = "erp:project-tree";
/** Beri tahu panel menu bahwa ruang/folder/proyek/favorit berubah. */
export const projectTreeChanged = () => window.dispatchEvent(new Event(CHANGED));

/** Pohon ruang → folder → proyek; dimuat ulang saat `projectTreeChanged()` dipanggil. */
export function useProjectTree(enabled = true) {
  const [tree, setTree] = useState<ProjectTree | null>(null);
  const load = useCallback(() => {
    void api<ProjectTree>("/project-spaces").then(setTree, () =>
      setTree((t) => t ?? { spaces: [], folders: [], projects: [] }),
    );
  }, []);
  useEffect(() => {
    if (!enabled) return;
    load();
    window.addEventListener(CHANGED, load);
    return () => window.removeEventListener(CHANGED, load);
  }, [enabled, load]);
  return tree;
}
