import { describe, expect, it } from "vitest";
import { isCommonPassword, passwordContextProblem, passwordSchema } from "./password-policy.js";

describe("kebijakan kata sandi", () => {
  it("minimal 10 karakter dan menolak kata sandi umum/pola lemah", () => {
    expect(passwordSchema.safeParse("Pendek1!").success).toBe(false);
    for (const pw of [
      "password123",
      "1234567890",
      "qwertyuiop",
      "aaaaaaaaaaaa",
      "9876543210",
      "Bismillah123",
    ])
      expect(isCommonPassword(pw), pw).toBe(true);
    expect(passwordSchema.safeParse("Kebun-Sawit-2026").success).toBe(true);
  });

  it("menolak kata sandi yang memuat email, slug tenant, atau nama perusahaan", () => {
    expect(passwordContextProblem("budi.santoso2026", { email: "budi.santoso@contoh.id" })).not.toBeNull();
    expect(passwordContextProblem("Agromakmur#99", { tenantSlug: "agro-makmur" })).not.toBeNull();
    expect(passwordContextProblem("sentosa-jaya-1", { companyName: "PT Sentosa Jaya" })).not.toBeNull();
    expect(
      passwordContextProblem("Kebun-Sawit-2026", { email: "budi@contoh.id", tenantSlug: "agro" }),
    ).toBeNull();
  });
});
