"use client";

import type { DocNode } from "@erp/shared";
import { api, ApiError, API_URL, requestCompanyId, session } from "../../lib/api";

export interface TreePage {
  id: string;
  parentId: string | null;
  title: string;
  icon: string | null;
  sequence: number;
  isTemplate: boolean;
  locked: boolean;
  updatedAt: string;
  archivedAt: string | null;
  favorite: boolean;
}

export interface DocPage {
  id: string;
  companyId: string;
  projectId: string | null;
  spaceId: string | null;
  parentId: string | null;
  title: string;
  icon: string | null;
  content: DocNode;
  contentText: string;
  locked: boolean;
  isTemplate: boolean;
  createdBy: string | null;
  createdByName: string | null;
  updatedByName: string | null;
  createdAt: string;
  updatedAt: string;
  archivedAt: string | null;
  crumbs: { id: string; title: string; icon: string | null }[];
  children: { id: string; title: string; icon: string | null }[];
  favorite: boolean;
  project: { id: string; code: string; name: string } | null;
  canEdit: boolean;
  canManage: boolean;
}

export interface PageSummary {
  id: string;
  title: string;
  icon: string | null;
  locked: boolean;
  isTemplate: boolean;
  updatedAt: string;
}

export const docHref = (id: string, projectId?: string | null) =>
  projectId ? `/projects/${projectId}?tab=docs&page=${id}` : `/docs/${id}`;

/** Unggah gambar mentah ke halaman → id file untuk node `docImage`. */
export async function uploadDocImage(pageId: string, file: File): Promise<{ id: string; fileName: string }> {
  const send = () => {
    const headers: Record<string, string> = { "Content-Type": "application/octet-stream" };
    const token = session.token();
    if (token) headers.Authorization = `Bearer ${token}`;
    const company = requestCompanyId();
    if (company) headers["X-Company-Id"] = company;
    return fetch(`${API_URL}/docs/pages/${pageId}/files?name=${encodeURIComponent(file.name)}`, {
      method: "POST",
      headers,
      body: file,
    });
  };
  let res = await send().catch(() => {
    throw new ApiError(0, "Server tidak bisa dihubungi");
  });
  if (res.status === 401) {
    await api("/auth/me").catch(() => undefined);
    res = await send();
  }
  const data = (await res.json().catch(() => ({}))) as { message?: string; id: string; fileName: string };
  if (!res.ok) throw new ApiError(res.status, data.message || res.statusText);
  return data;
}
