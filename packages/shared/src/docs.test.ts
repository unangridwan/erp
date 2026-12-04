import { describe, expect, it } from "vitest";
import {
  DOC_TEMPLATES,
  DocValidationError,
  extractFileIds,
  extractMentions,
  extractText,
  safeHref,
  sanitizeDoc,
  textToDoc,
} from "./docs.js";

const U1 = "11111111-1111-4111-8111-111111111111";
const U2 = "22222222-2222-4222-8222-222222222222";

const doc = (...content: unknown[]) => ({ type: "doc", content });
const para = (...content: unknown[]) => ({ type: "paragraph", content });

describe("sanitizeDoc", () => {
  it("menerima node & format dalam daftar putih, membuang atribut asing", () => {
    const out = sanitizeDoc(
      doc(
        { type: "heading", attrs: { level: 2, onclick: "x" }, content: [{ type: "text", text: "Judul" }] },
        para({
          type: "text",
          text: "tautan",
          marks: [
            { type: "bold" },
            { type: "link", attrs: { href: "https://contoh.id", target: "_blank", rel: null, class: null } },
          ],
        }),
        {
          type: "taskList",
          content: [
            { type: "taskItem", attrs: { checked: true }, content: [para({ type: "text", text: "a" })] },
          ],
        },
        { type: "mention", attrs: { id: U1, label: "Budi", kind: "user" } },
      ),
    );
    expect(out.content![0]).toEqual({
      type: "heading",
      attrs: { level: 2 },
      content: [{ type: "text", text: "Judul" }],
    });
    expect(out.content![1]!.content![0]!.marks![1]!.attrs!.href).toBe("https://contoh.id");
  });

  it("menolak node, format, dan tautan berbahaya", () => {
    expect(() => sanitizeDoc(doc({ type: "iframe", attrs: { src: "https://x" } }))).toThrow(
      DocValidationError,
    );
    expect(() => sanitizeDoc(doc(para({ type: "text", text: "a", marks: [{ type: "script" }] })))).toThrow(
      DocValidationError,
    );
    expect(() =>
      sanitizeDoc(
        doc(
          para({
            type: "text",
            text: "a",
            marks: [{ type: "link", attrs: { href: "javascript:alert(1)" } }],
          }),
        ),
      ),
    ).toThrow("Tautan tidak aman");
    expect(() =>
      sanitizeDoc(
        doc(
          para({ type: "text", text: "a", marks: [{ type: "link", attrs: { href: "data:text/html,x" } }] }),
        ),
      ),
    ).toThrow(DocValidationError);
    expect(() => sanitizeDoc(doc({ type: "heading", attrs: { level: 7 } }))).toThrow(DocValidationError);
    expect(() => sanitizeDoc(doc({ type: "docImage", attrs: { fileId: "../etc" } }))).toThrow(
      DocValidationError,
    );
    expect(() => sanitizeDoc({ type: "paragraph" })).toThrow("doc");
  });

  it("menolak dokumen terlalu besar atau terlalu dalam", () => {
    expect(() => sanitizeDoc(doc(para({ type: "text", text: "x".repeat(1_000_001) })))).toThrow("1 MB");
    let deep: unknown = para({ type: "text", text: "x" });
    for (let i = 0; i < 50; i++) deep = { type: "blockquote", content: [deep] };
    expect(() => sanitizeDoc(doc(deep))).toThrow("terlalu dalam");
  });

  it("safeHref hanya http(s), mailto, dan relatif", () => {
    expect(safeHref("mailto:a@b.c")).toBe("mailto:a@b.c");
    expect(safeHref("/projects/1")).toBe("/projects/1");
    expect(safeHref("//evil.com")).toBeUndefined();
    expect(safeHref(" JavaScript:alert(1)")).toBeUndefined();
  });

  it("semua template bawaan lolos validasi", () => {
    for (const t of DOC_TEMPLATES) expect(sanitizeDoc(t.doc())).toEqual(t.doc());
  });
});

describe("ekstraksi", () => {
  const d = doc(
    { type: "heading", attrs: { level: 1 }, content: [{ type: "text", text: "Rapat" }] },
    para(
      { type: "text", text: "Halo " },
      { type: "mention", attrs: { id: U1, label: "Budi", kind: "user" } },
    ),
    para(
      { type: "mention", attrs: { id: U1, label: "Budi", kind: "user" } },
      { type: "mention", attrs: { id: U2, label: "T", kind: "task" } },
    ),
    { type: "docImage", attrs: { fileId: U2 } },
  );
  it("extractText memisah blok & memuat label mention", () => {
    expect(extractText(d)).toBe("Rapat\nHalo @Budi\n@Budi@T");
  });
  it("extractMentions per jenis tanpa duplikat", () => {
    expect(extractMentions(d)).toEqual({ user: [U1], task: [U2], page: [] });
  });
  it("extractFileIds", () => {
    expect(extractFileIds(d)).toEqual([U2]);
  });
  it("textToDoc mengubah teks lama per baris", () => {
    expect(textToDoc("a\n\nb").content).toHaveLength(3);
    expect(textToDoc("").content).toEqual([]);
    expect(sanitizeDoc(textToDoc("a\nb"))).toBeTruthy();
  });
});
