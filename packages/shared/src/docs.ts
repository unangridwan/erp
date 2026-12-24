import { z } from "zod";

/** Node dokumen Tiptap/ProseMirror (JSON). */
export type DocNode = {
  type: string;
  attrs?: Record<string, unknown>;
  content?: DocNode[];
  text?: string;
  marks?: { type: string; attrs?: Record<string, unknown> }[];
};

export const EMPTY_DOC: DocNode = { type: "doc", content: [] };
/** Batas ukuran isi halaman (JSON) dan kedalaman node. */
export const DOC_MAX_BYTES = 1_000_000;
const MAX_DEPTH = 40;

export const DOC_CALLOUT_TONES = ["info", "success", "warning", "danger"] as const;
export const MENTION_KINDS = ["user", "task", "page"] as const;
export type MentionKind = (typeof MENTION_KINDS)[number];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const str = (max: number) => (v: unknown) => (typeof v === "string" && v.length <= max ? v : undefined);
const int = (min: number, max: number) => (v: unknown) =>
  typeof v === "number" && Number.isInteger(v) && v >= min && v <= max ? v : undefined;
const bool = (v: unknown) => (typeof v === "boolean" ? v : undefined);
const oneOf =
  <T extends string>(values: readonly T[]) =>
  (v: unknown) =>
    typeof v === "string" && (values as readonly string[]).includes(v) ? (v as T) : undefined;
const uuid = (v: unknown) => (typeof v === "string" && UUID.test(v) ? v : undefined);
const nullableUuid = (v: unknown) => (v === null ? null : uuid(v));
const colwidth = (v: unknown) =>
  v === null
    ? null
    : Array.isArray(v) && v.length <= 50 && v.every((x) => typeof x === "number" && x > 0 && x < 5000)
      ? v
      : undefined;

/** URL tautan yang aman: http(s), mailto, atau relatif ke aplikasi (bukan `javascript:`/`data:`). */
export function safeHref(href: unknown): string | undefined {
  if (typeof href !== "string" || href.length > 2000) return undefined;
  const h = href.trim();
  if (/^(https?:|mailto:)/i.test(h)) return h;
  if (/^\/(?![/\\])/.test(h) || h.startsWith("#")) return h;
  return undefined;
}

type AttrRule = (v: unknown) => unknown;
/** Daftar putih node: atribut yang boleh beserta validatornya. */
const NODES: Record<string, Record<string, AttrRule>> = {
  doc: {},
  paragraph: { textAlign: oneOf(["left", "center", "right"]) },
  text: {},
  heading: { level: int(1, 3), textAlign: oneOf(["left", "center", "right"]) },
  bulletList: {},
  orderedList: { start: int(0, 100000), type: str(5) },
  listItem: {},
  taskList: {},
  taskItem: { checked: bool },
  blockquote: {},
  codeBlock: { language: (v) => (v === null ? null : str(40)(v)) },
  horizontalRule: {},
  hardBreak: {},
  table: {},
  tableRow: {},
  tableHeader: { colspan: int(1, 50), rowspan: int(1, 500), colwidth },
  tableCell: { colspan: int(1, 50), rowspan: int(1, 500), colwidth },
  /** Gambar di halaman: `fileId` = `doc_page_files.id` (dimuat lewat API dengan hak akses halaman). */
  docImage: { fileId: uuid, alt: str(300), width: int(40, 2000) },
  mention: {
    id: uuid,
    label: str(200),
    kind: oneOf(MENTION_KINDS),
    mentionSuggestionChar: oneOf(["@"]),
  },
  callout: { tone: oneOf(DOC_CALLOUT_TONES) },
  /** Sematan daftar tugas proyek (read-only, langsung). */
  projectTasks: { projectId: uuid, viewId: nullableUuid },
  /** Sematan daftar halaman anak. */
  childPages: {},
};

const MARKS: Record<string, Record<string, AttrRule>> = {
  bold: {},
  italic: {},
  strike: {},
  underline: {},
  code: {},
  highlight: {
    color: (v) => (v === null ? null : typeof v === "string" && /^#[0-9a-f]{6}$/i.test(v) ? v : undefined),
  },
  link: {
    href: safeHref,
    target: oneOf(["_blank"]),
    rel: (v) => (v === null ? null : str(100)(v)),
    class: (v) => (v === null ? null : undefined),
  },
};

export class DocValidationError extends Error {}

function cleanAttrs(
  kind: string,
  rules: Record<string, AttrRule>,
  attrs: Record<string, unknown> | undefined,
) {
  if (!attrs) return undefined;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(attrs)) {
    const rule = rules[k];
    if (!rule) continue; // atribut asing dibuang
    if (v === undefined) continue;
    const ok = rule(v);
    if (ok === undefined) {
      if (kind === "link" && k === "href") throw new DocValidationError("Tautan tidak aman");
      if (v === null) continue;
      throw new DocValidationError(`Atribut ${kind}.${k} tidak valid`);
    }
    out[k] = ok;
  }
  return Object.keys(out).length ? out : undefined;
}

function cleanNode(node: unknown, depth: number): DocNode {
  if (depth > MAX_DEPTH) throw new DocValidationError("Struktur dokumen terlalu dalam");
  if (!node || typeof node !== "object" || Array.isArray(node))
    throw new DocValidationError("Node dokumen tidak valid");
  const n = node as Record<string, unknown>;
  const type = typeof n.type === "string" ? n.type : "";
  const rules = NODES[type];
  if (!rules) throw new DocValidationError(`Jenis blok "${type || "?"}" tidak didukung`);
  const out: DocNode = { type };
  const attrs = cleanAttrs(type, rules, n.attrs as Record<string, unknown> | undefined);
  if (attrs) out.attrs = attrs;
  if (type === "docImage" && !attrs?.fileId) throw new DocValidationError("Gambar tanpa file");
  if (type === "mention" && (!attrs?.id || !attrs?.kind)) throw new DocValidationError("Sebutan tidak valid");
  if (type === "projectTasks" && !attrs?.projectId)
    throw new DocValidationError("Sematan tugas tanpa proyek");
  if (type === "text") {
    if (typeof n.text !== "string" || !n.text) throw new DocValidationError("Teks kosong tidak valid");
    out.text = n.text;
  }
  if (n.marks !== undefined) {
    if (!Array.isArray(n.marks)) throw new DocValidationError("Format teks tidak valid");
    const marks = n.marks.map((m) => {
      const mk = m as { type?: unknown; attrs?: Record<string, unknown> };
      const mt = typeof mk?.type === "string" ? mk.type : "";
      const mr = MARKS[mt];
      if (!mr) throw new DocValidationError(`Format "${mt || "?"}" tidak didukung`);
      const ma = cleanAttrs(mt, mr, mk.attrs);
      if (mt === "link" && !ma?.href) throw new DocValidationError("Tautan tidak aman");
      return ma ? { type: mt, attrs: ma } : { type: mt };
    });
    if (marks.length) out.marks = marks;
  }
  if (n.content !== undefined) {
    if (!Array.isArray(n.content)) throw new DocValidationError("Isi blok tidak valid");
    out.content = n.content.map((c) => cleanNode(c, depth + 1));
  }
  return out;
}

/**
 * Validasi & bersihkan dokumen Tiptap di server: hanya node/format/atribut dalam daftar putih, tautan aman, ukuran
 * ≤ 1 MB. Atribut asing dibuang; node/format asing, tautan `javascript:`, dsb. ditolak (`DocValidationError`).
 */
export function sanitizeDoc(input: unknown): DocNode {
  const size = JSON.stringify(input ?? null).length;
  if (size > DOC_MAX_BYTES) throw new DocValidationError("Isi halaman terlalu besar (maks. 1 MB)");
  const doc = cleanNode(input, 0);
  if (doc.type !== "doc") throw new DocValidationError("Dokumen harus diawali node doc");
  return doc;
}

const BLOCKS = new Set([
  "paragraph",
  "heading",
  "listItem",
  "taskItem",
  "blockquote",
  "codeBlock",
  "tableRow",
  "callout",
]);

/** Teks polos isi halaman (untuk pencarian & cuplikan): blok dipisah baris baru. */
export function extractText(doc: DocNode | null | undefined, max = 200_000): string {
  const parts: string[] = [];
  const walk = (n: DocNode) => {
    if (n.type === "text" && n.text) parts.push(n.text);
    else if (n.type === "mention") parts.push(`@${String(n.attrs?.label ?? "")}`);
    else if (n.type === "hardBreak") parts.push("\n");
    else if (n.type === "tableCell" || n.type === "tableHeader") parts.push(" ");
    n.content?.forEach(walk);
    if (BLOCKS.has(n.type)) parts.push("\n");
  };
  if (doc) walk(doc);
  return parts
    .join("")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .slice(0, max);
}

/** Id yang disebut di isi halaman, per jenis (tanpa duplikat). */
export function extractMentions(doc: DocNode | null | undefined): Record<MentionKind, string[]> {
  const out: Record<MentionKind, Set<string>> = { user: new Set(), task: new Set(), page: new Set() };
  const walk = (n: DocNode) => {
    if (n.type === "mention") {
      const kind = n.attrs?.kind as MentionKind | undefined;
      const id = n.attrs?.id;
      if (kind && kind in out && typeof id === "string") out[kind].add(id);
    }
    n.content?.forEach(walk);
  };
  if (doc) walk(doc);
  return { user: [...out.user], task: [...out.task], page: [...out.page] };
}

/** Id file gambar yang dipakai di halaman. */
export function extractFileIds(doc: DocNode | null | undefined): string[] {
  const ids = new Set<string>();
  const walk = (n: DocNode) => {
    if (n.type === "docImage" && typeof n.attrs?.fileId === "string") ids.add(n.attrs.fileId);
    n.content?.forEach(walk);
  };
  if (doc) walk(doc);
  return [...ids];
}

/** Konversi teks lama (mis. deskripsi tugas) menjadi dokumen: satu paragraf per baris. */
export function textToDoc(text: string | null | undefined): DocNode {
  const lines = (text ?? "").replace(/\r\n/g, "\n").split("\n");
  const content = lines.map((l) =>
    l ? { type: "paragraph", content: [{ type: "text", text: l }] } : { type: "paragraph" },
  );
  return { type: "doc", content: text ? content : [] };
}

/* ───────────── Template bawaan ───────────── */

const t = (text: string): DocNode => ({ type: "text", text });
const p = (text = ""): DocNode => (text ? { type: "paragraph", content: [t(text)] } : { type: "paragraph" });
const h = (level: 1 | 2 | 3, text: string): DocNode => ({
  type: "heading",
  attrs: { level },
  content: [t(text)],
});
const ul = (items: string[]): DocNode => ({
  type: "bulletList",
  content: items.map((i) => ({ type: "listItem", content: [p(i)] })),
});
const ol = (items: string[]): DocNode => ({
  type: "orderedList",
  content: items.map((i) => ({ type: "listItem", content: [p(i)] })),
});
const todo = (items: string[]): DocNode => ({
  type: "taskList",
  content: items.map((i) => ({ type: "taskItem", attrs: { checked: false }, content: [p(i)] })),
});
const callout = (tone: (typeof DOC_CALLOUT_TONES)[number], text: string): DocNode => ({
  type: "callout",
  attrs: { tone },
  content: [p(text)],
});
const table = (head: string[], rows: number): DocNode => ({
  type: "table",
  content: [
    { type: "tableRow", content: head.map((c) => ({ type: "tableHeader", content: [p(c)] })) },
    ...Array.from({ length: rows }, () => ({
      type: "tableRow",
      content: head.map(() => ({ type: "tableCell", content: [p()] })),
    })),
  ],
});

export type DocTemplate = { key: string; label: [string, string]; icon: string; doc: () => DocNode };

export const DOC_TEMPLATES: DocTemplate[] = [
  {
    key: "meeting",
    label: ["Notulen rapat", "Meeting notes"],
    icon: "🗓️",
    doc: () => ({
      type: "doc",
      content: [
        callout("info", "Tanggal, waktu & tempat rapat."),
        h(2, "Peserta"),
        ul([""]),
        h(2, "Agenda"),
        ol([""]),
        h(2, "Pembahasan & keputusan"),
        p(),
        h(2, "Tindak lanjut"),
        todo(["Tugas — penanggung jawab — tenggat"]),
      ],
    }),
  },
  {
    key: "prd",
    label: ["Spesifikasi produk (PRD)", "Product spec (PRD)"],
    icon: "📐",
    doc: () => ({
      type: "doc",
      content: [
        h(2, "Latar belakang"),
        p(),
        h(2, "Tujuan & ukuran keberhasilan"),
        ul([""]),
        h(2, "Di luar cakupan"),
        ul([""]),
        h(2, "Kebutuhan"),
        table(["#", "Kebutuhan", "Prioritas", "Catatan"], 3),
        h(2, "Desain & alur"),
        p(),
        h(2, "Pertanyaan terbuka"),
        todo([""]),
      ],
    }),
  },
  {
    key: "sop",
    label: ["SOP", "SOP"],
    icon: "📋",
    doc: () => ({
      type: "doc",
      content: [
        h(2, "Tujuan"),
        p(),
        h(2, "Ruang lingkup"),
        p(),
        h(2, "Penanggung jawab"),
        table(["Peran", "Tanggung jawab"], 2),
        h(2, "Langkah-langkah"),
        ol([""]),
        callout("warning", "Hal yang wajib diperhatikan."),
        h(2, "Dokumen terkait"),
        ul([""]),
      ],
    }),
  },
  {
    key: "retro",
    label: ["Retrospektif", "Retrospective"],
    icon: "🔁",
    doc: () => ({
      type: "doc",
      content: [
        h(2, "Yang berjalan baik"),
        ul([""]),
        h(2, "Yang perlu diperbaiki"),
        ul([""]),
        h(2, "Ide"),
        ul([""]),
        h(2, "Tindakan"),
        todo([""]),
      ],
    }),
  },
];

/* ───────────── Skema API ───────────── */

const title = z.string().trim().max(200);
const icon = z.string().trim().max(16).nullable();

export const docPageCreateSchema = z.object({
  title: title.default(""),
  icon: icon.optional(),
  parentId: z.string().uuid().nullable().optional(),
  projectId: z.string().uuid().nullable().optional(),
  /** Halaman milik ruang kerja proyek (tidak bersamaan dengan `projectId`). */
  spaceId: z.string().uuid().nullable().optional(),
  /** Template bawaan (`DOC_TEMPLATES.key`) atau halaman template (`fromPageId`). */
  template: z.string().max(40).optional(),
  fromPageId: z.string().uuid().optional(),
  isTemplate: z.boolean().optional(),
});

export const docPagePatchSchema = z.object({
  title: title.optional(),
  icon: icon.optional(),
  content: z.unknown().optional(),
  locked: z.boolean().optional(),
  isTemplate: z.boolean().optional(),
  /** `updatedAt` halaman saat mulai disunting; beda dengan server → 409 (konflik). */
  baseUpdatedAt: z.string().datetime({ offset: true }).optional(),
});

export const docPageMoveSchema = z.object({
  parentId: z.string().uuid().nullable(),
  /** Posisi di antara saudara (0 = paling atas). */
  index: z.number().int().min(0).max(10000),
});
