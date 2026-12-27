import { api, API_URL, ApiError, requestCompanyId, session } from "../../lib/api";

export const errorText = (e: unknown) =>
  e instanceof ApiError
    ? (Object.values(e.fieldErrors)[0] ?? e.message)
    : e instanceof Error
      ? e.message
      : String(e);

export interface DmsFolder {
  id: string;
  parentId: string | null;
  name: string;
  description: string | null;
  access: "company" | "restricted";
  sequence: number;
  level: "read" | "write";
  documents: number;
}

export interface DmsDocumentRow {
  id: string;
  number: string;
  title: string;
  description: string | null;
  kind: string;
  tags: string[];
  folderId: string;
  folder: string;
  owner: string | null;
  ownerId: string | null;
  fileName: string | null;
  version: number | null;
  size: number | null;
  mime: string | null;
  issuedDate: string | null;
  validUntil: string | null;
  reviewDate: string | null;
  resModel: string | null;
  resId: string | null;
  state: "draft" | "in_approval" | "active" | "archived";
  approvalRequestId: string | null;
  approvedVersionId: string | null;
  deletedAt: string | null;
  updatedAt: string;
  level: "read" | "write";
}

export interface DmsVersion {
  id: string;
  version: number;
  fileName: string;
  note: string | null;
  createdAt: string;
  createdBy: string | null;
  size: number;
  mime: string;
  sha256: string;
}

export interface DmsDocument extends DmsDocumentRow {
  versions: DmsVersion[];
  current: DmsVersion | null;
}

export const fileSize = (n: number | null | undefined) =>
  n == null
    ? ""
    : n < 1024
      ? `${n} B`
      : n < 1024 * 1024
        ? `${(n / 1024).toFixed(0)} KB`
        : `${(n / 1024 / 1024).toFixed(1)} MB`;

/** Judul bawaan dari nama file (tanpa ekstensi). */
export const titleOf = (name: string) =>
  name
    .replace(/\.[^.]+$/, "")
    .replace(/[_]+/g, " ")
    .trim() || name;

/** Unggah isi file mentah (tanpa base64) → id blob untuk dokumen/versi. */
export async function uploadFile(file: File): Promise<{ blobId: string; fileName: string; size: number }> {
  const send = () => {
    const headers: Record<string, string> = { "Content-Type": "application/octet-stream" };
    const token = session.token();
    if (token) headers.Authorization = `Bearer ${token}`;
    const company = requestCompanyId();
    if (company) headers["X-Company-Id"] = company;
    return fetch(`${API_URL}/dms/upload?name=${encodeURIComponent(file.name)}`, {
      method: "POST",
      headers,
      body: file,
    });
  };
  let res = await send().catch(() => {
    throw new ApiError(0, "Server tidak bisa dihubungi");
  });
  if (res.status === 401) {
    // Perpanjang sesi lewat permintaan biasa, lalu coba sekali lagi.
    await api("/auth/me").catch(() => undefined);
    res = await send();
  }
  const data = (await res.json().catch(() => ({}))) as {
    message?: string;
    blobId: string;
    fileName: string;
    size: number;
  };
  if (!res.ok) throw new ApiError(res.status, data.message || res.statusText);
  return data;
}
