import { describe, expect, it } from "vitest";
import { renderContractTemplate } from "./contract-doc.js";
import {
  DEFAULT_LETTER_BODIES,
  LETTER_PLACEHOLDERS,
  letterTemplateSchema,
  serviceLength,
} from "./letters.js";

describe("surat SDM", () => {
  it("serviceLength: tahun & bulan penuh", () => {
    expect(serviceLength("2020-03-15", "2026-12-02")).toBe("6 tahun 8 bulan");
    expect(serviceLength("2026-11-20", "2026-12-02")).toBe("kurang dari 1 bulan");
    expect(serviceLength("2025-12-02", "2026-12-02")).toBe("1 tahun");
  });

  it("template sistem hanya memakai placeholder yang terdaftar untuk jenisnya", () => {
    for (const [kind, t] of Object.entries(DEFAULT_LETTER_BODIES)) {
      const keys = new Set(LETTER_PLACEHOLDERS[kind as keyof typeof LETTER_PLACEHOLDERS].map(([k]) => k));
      const used = [...`${t.title}\n${t.body}`.matchAll(/\{([a-z_]+)\}/g)].map((m) => m[1]!);
      expect(used.filter((k) => !keys.has(k))).toEqual([]);
      const vars = Object.fromEntries([...keys].map((k) => [k, "X"]));
      expect(renderContractTemplate(t.body, vars)).not.toMatch(/\{[a-z_]+\}/);
    }
  });

  it("validasi template", () => {
    expect(
      letterTemplateSchema.safeParse({ kind: "decree", name: "SK", title: "SK", body: "x" }).success,
    ).toBe(true);
    expect(letterTemplateSchema.safeParse({ kind: "memo", name: "SK", title: "SK", body: "x" }).success).toBe(
      false,
    );
  });
});
