import type { INestApplication } from "@nestjs/common";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp, hasDb, signup, uniqueSlug } from "./helpers.js";

describe.skipIf(!hasDb)("Kebijakan kata sandi di API", () => {
  let app: INestApplication;
  beforeAll(async () => {
    app = await createApp();
  });
  afterAll(() => app?.close());

  const tryPassword = (password: string, email = "pemilik@example.com") => {
    const slug = uniqueSlug("pw");
    return request(app.getHttpServer())
      .post("/auth/signup")
      .send({ tenantSlug: slug, companyName: "PT Uji Sandi", name: "Pemilik", email, password });
  };

  it("signup menolak sandi pendek, umum, atau memuat email/perusahaan", async () => {
    expect((await tryPassword("Pendek1!").expect(400)).body.message).toBeTruthy();
    await tryPassword("password123").expect(400);
    await tryPassword("1234567890").expect(400);
    await tryPassword("pemilik-2026!").expect(400);
    await tryPassword("Uji-Sandi-999").expect(400);
    await tryPassword("Kebun-Sawit-2026").expect(201);
  });

  it("pembuatan user oleh admin menerapkan kebijakan yang sama", async () => {
    const a = await signup(app, "pwuser");
    const me = (await a.get("/auth/me")).body;
    const body = (password: string) => ({
      name: "Dewi",
      email: "dewi.lestari@example.com",
      password,
      companyIds: [me.activeCompanyId],
    });
    await a.post("/users", body("qwertyuiop")).expect(400);
    await a.post("/users", body("dewilestari99")).expect(400);
    await a.post("/users", body("Gudang-Pusat-77")).expect(201);
  });
});
