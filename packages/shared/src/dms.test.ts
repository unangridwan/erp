import { describe, expect, it } from "vitest";
import {
  dmsDocumentSchema,
  dmsFolderAccessSchema,
  folderAccess,
  folderPath,
  safeFileName,
  sniffMime,
} from "./dms.js";

const b = (...xs: number[]) => new Uint8Array([...xs, ...new Array(16).fill(0x20)]);

describe("sniffMime", () => {
  it("cocokkan isi dengan ekstensi; tolak executable & ekstensi tak dikenal", () => {
    expect(sniffMime(b(0x25, 0x50, 0x44, 0x46), "Izin.PDF")).toBe("application/pdf");
    expect(sniffMime(b(0x89, 0x50, 0x4e, 0x47), "a.png")).toBe("image/png");
    expect(sniffMime(b(0x50, 0x4b, 0x03, 0x04), "a.docx")).toMatch(/wordprocessingml/);
    expect(sniffMime(new TextEncoder().encode("a,b\n1,2"), "a.csv")).toBe("text/csv");
    expect(sniffMime(b(0x4d, 0x5a), "virus.pdf")).toBeNull();
    expect(sniffMime(b(0x89, 0x50, 0x4e, 0x47), "a.pdf")).toBeNull();
    expect(sniffMime(b(0x25, 0x50, 0x44, 0x46), "a.exe")).toBeNull();
    expect(sniffMime(new Uint8Array([0x61, 0, 0x62]), "a.txt")).toBeNull();
  });
  it("nama file aman", () => {
    expect(safeFileName('C:\\x\\"Kontrak"\n.pdf')).toBe("Kontrak.pdf");
    expect(safeFileName("")).toBe("dokumen");
  });
});

describe("folderAccess", () => {
  const folders = [
    { id: "root", parentId: null, access: "company" as const },
    { id: "legal", parentId: "root", access: "restricted" as const },
    { id: "legal-sub", parentId: "legal", access: "company" as const },
  ];
  const rules = [
    { folderId: "legal", userId: "u1", roleId: null, departmentId: null, level: "write" as const },
    { folderId: "legal", userId: null, roleId: null, departmentId: "d1", level: "read" as const },
  ];
  const who = (o: Partial<Parameters<typeof folderAccess>[3]>) => ({
    userId: "x",
    roleIds: [],
    departmentId: null,
    manage: false,
    write: true,
    ...o,
  });
  it("folder perusahaan terbuka; folder terbatas diwariskan ke subfolder", () => {
    expect(folderAccess(folders, rules, "root", who({}))).toBe("write");
    expect(folderAccess(folders, rules, "root", who({ write: false }))).toBe("read");
    expect(folderAccess(folders, rules, "legal-sub", who({}))).toBe("none");
    expect(folderAccess(folders, rules, "legal-sub", who({ userId: "u1" }))).toBe("write");
    expect(folderAccess(folders, rules, "legal", who({ departmentId: "d1" }))).toBe("read");
    expect(folderAccess(folders, rules, "legal", who({ manage: true }))).toBe("write");
    expect(folderPath(folders, "legal-sub").map((f) => f.id)).toEqual(["root", "legal", "legal-sub"]);
  });
});

describe("skema", () => {
  it("dokumen: tanggal berlaku & tautan, tag dinormalkan; aturan akses tepat satu subjek", () => {
    const base = { folderId: "00000000-0000-4000-8000-000000000001", title: "Izin" };
    expect(dmsDocumentSchema.parse({ ...base, tags: ["Legal", "legal", "NIB"] }).tags).toEqual([
      "legal",
      "nib",
    ]);
    expect(
      dmsDocumentSchema.safeParse({ ...base, issuedDate: "2026-02-01", validUntil: "2026-01-01" }).success,
    ).toBe(false);
    expect(dmsDocumentSchema.safeParse({ ...base, resModel: "partner" }).success).toBe(false);
    expect(
      dmsFolderAccessSchema.safeParse({
        access: "restricted",
        rules: [{ userId: base.folderId, roleId: base.folderId }],
      }).success,
    ).toBe(false);
  });
});
