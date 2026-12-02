import { z } from "zod";

/** Manajemen dokumen: jenis dokumen, deteksi tipe file, hak akses folder. */
export const DMS_KIND_VALUES = [
  "sop",
  "contract",
  "permit",
  "certificate",
  "legal",
  "minutes",
  "policy",
  "form",
  "report",
  "other",
] as const;
export type DmsKind = (typeof DMS_KIND_VALUES)[number];
export const DMS_KIND_LABEL: Record<DmsKind, [string, string]> = {
  sop: ["SOP / prosedur", "SOP / procedure"],
  contract: ["Kontrak / perjanjian", "Contract / agreement"],
  permit: ["Izin usaha", "Business permit"],
  certificate: ["Sertifikat", "Certificate"],
  legal: ["Legalitas / akta", "Legal / deed"],
  minutes: ["Notulen", "Minutes"],
  policy: ["Kebijakan", "Policy"],
  form: ["Formulir", "Form"],
  report: ["Laporan", "Report"],
  other: ["Lainnya", "Other"],
};
export const DMS_STATE_LABEL: Record<"draft" | "in_approval" | "active" | "archived", [string, string]> = {
  draft: ["Draf", "Draft"],
  in_approval: ["Menunggu persetujuan", "Awaiting approval"],
  active: ["Berlaku", "Active"],
  archived: ["Diarsipkan", "Archived"],
};

/** Tipe file yang boleh disimpan: ekstensi → mime. File yang bisa dieksekusi tidak diterima. */
export const DMS_ALLOWED: Record<string, string> = {
  pdf: "application/pdf",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  txt: "text/plain",
  csv: "text/csv",
  md: "text/markdown",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  odt: "application/vnd.oasis.opendocument.text",
  ods: "application/vnd.oasis.opendocument.spreadsheet",
  doc: "application/msword",
  xls: "application/vnd.ms-excel",
  ppt: "application/vnd.ms-powerpoint",
  zip: "application/zip",
};

const ZIP_BASED = new Set(["docx", "xlsx", "pptx", "odt", "ods", "zip"]);
const OLE_BASED = new Set(["doc", "xls", "ppt"]);
const TEXT_BASED = new Set(["txt", "csv", "md"]);

const starts = (b: Uint8Array, sig: number[], at = 0) => sig.every((v, i) => b[at + i] === v);

/**
 * Tentukan mime dari isi file (magic bytes) & ekstensi nama file. `null` = tipe tidak diizinkan atau isi tidak cocok
 * dengan ekstensinya (mis. file .exe yang diganti nama menjadi .pdf).
 */
export function sniffMime(bytes: Uint8Array, fileName: string): string | null {
  const ext = fileName.toLowerCase().split(".").pop() ?? "";
  if (!(ext in DMS_ALLOWED)) return null;
  // Executable Windows/ELF/Mach-O tidak pernah diterima apa pun ekstensinya.
  if (
    starts(bytes, [0x4d, 0x5a]) ||
    starts(bytes, [0x7f, 0x45, 0x4c, 0x46]) ||
    starts(bytes, [0xcf, 0xfa, 0xed, 0xfe])
  )
    return null;
  const ok =
    ext === "pdf"
      ? starts(bytes, [0x25, 0x50, 0x44, 0x46]) // %PDF
      : ext === "png"
        ? starts(bytes, [0x89, 0x50, 0x4e, 0x47])
        : ext === "jpg" || ext === "jpeg"
          ? starts(bytes, [0xff, 0xd8, 0xff])
          : ext === "gif"
            ? starts(bytes, [0x47, 0x49, 0x46, 0x38])
            : ext === "webp"
              ? starts(bytes, [0x52, 0x49, 0x46, 0x46]) && starts(bytes, [0x57, 0x45, 0x42, 0x50], 8)
              : ZIP_BASED.has(ext)
                ? starts(bytes, [0x50, 0x4b, 0x03, 0x04]) || starts(bytes, [0x50, 0x4b, 0x05, 0x06])
                : OLE_BASED.has(ext)
                  ? starts(bytes, [0xd0, 0xcf, 0x11, 0xe0])
                  : TEXT_BASED.has(ext)
                    ? !bytes.subarray(0, 4096).includes(0)
                    : false;
  return ok ? DMS_ALLOWED[ext]! : null;
}

/** Nama file aman untuk header unduhan (tanpa path & karakter kontrol). */
export const safeFileName = (name: string) =>
  name
    .replace(/^.*[\\/]/, "")
    .split("")
    .filter((c) => c.charCodeAt(0) >= 0x20 && c.charCodeAt(0) !== 0x7f && c !== '"')
    .join("")
    .trim()
    .slice(0, 255) || "dokumen";

export interface DmsFolderNode {
  id: string;
  parentId: string | null;
  access: "company" | "restricted";
}
export interface DmsAccessRule {
  folderId: string;
  userId: string | null;
  roleId: string | null;
  departmentId: string | null;
  level: "read" | "write";
}
export interface DmsSubject {
  userId: string;
  roleIds: string[];
  departmentId: string | null;
  /** Pengelola dokumen (`dms.manage`) melihat & mengubah semua folder. */
  manage: boolean;
  /** Hak tulis modul (`dms.write`); tanpa ini hanya baca. */
  write: boolean;
}

/**
 * Hak efektif pada folder: folder terbatas terdekat (diri sendiri atau induk) menentukan aturan; tanpa folder terbatas di
 * jalurnya, semua pengguna modul boleh membaca (dan menulis bila punya `dms.write`).
 */
export function folderAccess(
  folders: DmsFolderNode[],
  rules: DmsAccessRule[],
  folderId: string,
  who: DmsSubject,
): "none" | "read" | "write" {
  if (who.manage) return "write";
  const byId = new Map(folders.map((f) => [f.id, f]));
  let f = byId.get(folderId);
  const seen = new Set<string>();
  while (f && f.access !== "restricted" && f.parentId && !seen.has(f.id)) {
    seen.add(f.id);
    f = byId.get(f.parentId);
  }
  if (!f) return "none";
  if (f.access !== "restricted") return who.write ? "write" : "read";
  const mine = rules.filter(
    (r) =>
      r.folderId === f!.id &&
      (r.userId === who.userId ||
        (r.roleId && who.roleIds.includes(r.roleId)) ||
        (r.departmentId && r.departmentId === who.departmentId)),
  );
  if (!mine.length) return "none";
  return mine.some((r) => r.level === "write") && who.write ? "write" : "read";
}

/** Jalur folder dari akar (untuk breadcrumb). */
export function folderPath<T extends { id: string; parentId: string | null }>(folders: T[], id: string): T[] {
  const byId = new Map(folders.map((f) => [f.id, f]));
  const out: T[] = [];
  const seen = new Set<string>();
  for (let f = byId.get(id); f && !seen.has(f.id); f = f.parentId ? byId.get(f.parentId) : undefined) {
    seen.add(f.id);
    out.unshift(f);
  }
  return out;
}

// ---- Skema ----
const optionalUuid = z
  .string()
  .uuid()
  .nullish()
  .or(z.literal("").transform(() => null));
const optionalDate = z
  .string()
  .date()
  .nullish()
  .or(z.literal("").transform(() => null));
const text = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullish()
    .transform((v) => v || null);

export const dmsFolderSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1)
    .max(120)
    .refine((v) => !/[\\/]/.test(v), "Nama folder tidak boleh berisi / atau \\"),
  parentId: optionalUuid,
  description: text(1000),
  sequence: z.coerce.number().int().min(0).max(100000).default(10),
});

export const dmsFolderAccessSchema = z.object({
  access: z.enum(["company", "restricted"]),
  rules: z
    .array(
      z
        .object({
          userId: optionalUuid,
          roleId: optionalUuid,
          departmentId: optionalUuid,
          level: z.enum(["read", "write"]).default("read"),
        })
        .refine(
          (r) => [r.userId, r.roleId, r.departmentId].filter(Boolean).length === 1,
          "Pilih satu: pengguna, peran, atau departemen",
        ),
    )
    .max(200)
    .default([]),
});

export const dmsDocumentSchema = z
  .object({
    folderId: z.string().uuid(),
    title: z.string().trim().min(1).max(250),
    description: text(5000),
    kind: z.enum(DMS_KIND_VALUES).default("other"),
    tags: z
      .array(z.string().trim().min(1).max(40))
      .max(30)
      .default([])
      .transform((t) => [...new Set(t.map((x) => x.toLowerCase()))]),
    issuedDate: optionalDate,
    validUntil: optionalDate,
    reviewDate: optionalDate,
    resModel: z.string().trim().max(60).nullish(),
    resId: optionalUuid,
    ownerId: optionalUuid,
    /** Draf (belum berlaku, mis. menunggu persetujuan), berlaku, atau diarsipkan. */
    state: z.enum(["draft", "active", "archived"]).optional(),
  })
  .superRefine((d, ctx) => {
    if (d.issuedDate && d.validUntil && d.validUntil < d.issuedDate)
      ctx.addIssue({ code: "custom", message: "Berlaku s.d. sebelum tanggal terbit", path: ["validUntil"] });
    if (!!d.resModel !== !!d.resId)
      ctx.addIssue({ code: "custom", message: "Pilih dokumen bisnis yang ditautkan", path: ["resId"] });
  });

export const dmsCreateSchema = z.object({
  blobId: z.string().uuid(),
  fileName: z.string().trim().min(1).max(255),
});
export const dmsVersionSchema = dmsCreateSchema.extend({ note: text(500) });
export const dmsMoveSchema = z.object({
  ids: z.array(z.string().uuid()).min(1).max(500),
  folderId: z.string().uuid(),
});

export const dmsShareSchema = z.object({
  expiresInDays: z.coerce.number().int().min(1).max(365).default(7),
  password: z
    .string()
    .max(100)
    .nullish()
    .transform((v) => v || null)
    .refine((v) => !v || v.length >= 6, "Kata sandi minimal 6 karakter"),
  maxDownloads: z.coerce.number().int().min(1).max(10000).nullish(),
});
export const dmsShareDownloadSchema = z.object({ password: z.string().max(100).nullish() });
