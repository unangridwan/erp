import type { INestApplication } from "@nestjs/common";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Mailer } from "../src/common/mailer.js";
import { client, createApp, hasDb, signup } from "./helpers.js";

const PW = "Kj7#vbnQwe21";
const NEW_PW = "Zr4!mtpLxu88";

/** Regresi temuan audit keamanan Desember 2026. */
describe.skipIf(!hasDb)("Perbaikan audit keamanan", () => {
  let app: INestApplication;
  let owner: Awaited<ReturnType<typeof signup>>;
  let adminA: ReturnType<typeof client>;
  let adminAInB: ReturnType<typeof client>;
  let ownerB: ReturnType<typeof client>;
  let coA: string;
  let coB: string;
  let adminRole: string;
  let staff: string;

  const http = () => request(app.getHttpServer());
  const login = (email: string, password: string) =>
    http().post("/auth/login").send({ tenantSlug: owner.slug, email, password });
  const newUser = async (email: string, roleIds: string[], companyIds: string[]) =>
    (await owner.post("/users", { name: "Uji", email, password: PW, roleIds, companyIds }).expect(201)).body
      .id as string;
  const role = async (code: string, permissions: string[]) =>
    (await owner.post("/roles", { code, name: code, permissions }).expect(201)).body.id as string;
  const resetToken = (to: string) => {
    const mail = app
      .get(Mailer)
      .outbox.filter((m) => m.to === to && m.text?.includes("/reset-password#token="))
      .at(-1);
    return mail && decodeURIComponent(mail.text!.match(/#token=(\S+)/)![1]!);
  };

  beforeAll(async () => {
    app = await createApp();
    owner = await signup(app, "audit");
    coA = (await owner.get("/auth/me")).body.companies[0].id;
    coB = (await owner.post("/companies", { code: "PTB", name: "PT B" }).expect(201)).body.id;
    ownerB = client(app, owner.token, coB);
    adminRole = (await owner.get("/roles")).body.find((r: { permissions: string[] }) =>
      r.permissions.includes("*"),
    ).id;
    staff = await role("staf", ["partner.read"]);
    const id = await newUser("admin-a@example.com", [staff], [coA, coB]);
    await owner
      .put(`/users/${id}/roles`, { roles: [{ roleId: staff }, { roleId: adminRole, companyId: coA }] })
      .expect(200);
    const token = (await login("admin-a@example.com", PW).expect(200)).body.token;
    adminA = client(app, token, coA);
    adminAInB = client(app, token, coB);
    await adminA.get("/users").expect(200);
    await adminAInB.get("/users").expect(403);
  });
  afterAll(() => app?.close());

  describe("admin satu perusahaan tidak bisa meluas ke perusahaan lain", () => {
    it("SSO tenant hanya untuk admin semua perusahaan", async () => {
      const body = {
        protocol: "oidc",
        label: "x",
        issuer: "https://idp.example.com",
        clientId: "x",
        clientSecret: "y",
        allowedDomains: [],
        autoProvision: false,
        enforce: false,
        active: false,
      };
      await adminA.put("/auth/sso/config", body).expect(403);
      await adminA.delete("/auth/sso/config").expect(403);
      await owner.put("/auth/sso/config", body).expect(200);
      await owner.delete("/auth/sso/config").expect(204);
    });

    it("aplikasi terhubung & rahasianya hanya untuk admin semua perusahaan", async () => {
      const body = {
        name: "Aplikasi",
        redirectUris: ["https://app.example.com/cb"],
        serviceRoleIds: [adminRole],
      };
      await adminA.post("/connected-apps", body).expect(403);
      const id = (await owner.post("/connected-apps", body).expect(201)).body.id;
      await adminA.post(`/connected-apps/${id}/rotate-secret`).expect(403);
      await adminA.post(`/connected-apps/${id}/rotate-webhook-secret`).expect(403);
      await adminA.patch(`/connected-apps/${id}`, { name: "Lain" }).expect(403);
      await adminA.delete(`/connected-apps/${id}`).expect(403);
      await owner.post(`/connected-apps/${id}/rotate-secret`).expect(200);
    });

    it("isi peran hanya bisa diubah bila berhak di semua perusahaan pemegangnya", async () => {
      const edit = (permissions: string[]) => ({ code: "staf", name: "staf", permissions });
      await adminA.put(`/roles/${staff}`, edit(["*"])).expect(403);
      await adminA.put(`/roles/${staff}`, edit(["partner.read", "sales.read"])).expect(403);
      await adminAInB.get("/users").expect(403);

      // Peran yang hanya dipakai di PT A tetap bisa dikelola admin PT A.
      const local = await role("lokal", ["partner.read"]);
      await newUser("lokal@example.com", [local], [coA]);
      const put = (permissions: string[]) =>
        adminA.put(`/roles/${local}`, { code: "lokal", name: "lokal", permissions });
      await put(["partner.read", "sales.read"]).expect(200);

      // Undangan yang belum diterima untuk PT B ikut dihitung.
      await owner
        .post("/users/invite", {
          name: "Calon",
          email: "calon@example.com",
          roleIds: [local],
          companyIds: [coB],
        })
        .expect(201);
      await put(["partner.read"]).expect(403);
    });

    it("perusahaan yang tidak dikelola tidak bisa ditambahkan ke akun", async () => {
      const sales = await role("jual", ["sales.read"]);
      const id = await newUser("boneka@example.com", [sales], [coA]);
      await adminA.patch(`/users/${id}`, { companyIds: [coA, coB] }).expect(403);
      await adminA.patch(`/users/${id}`, { companyIds: [coA], name: "Boneka" }).expect(200);
      await owner.patch(`/users/${id}`, { companyIds: [coA, coB] }).expect(200);
    });
  });

  it("rekening & kredit kontak khusus perusahaan lain tidak terbaca maupun bisa diubah", async () => {
    const partner = (
      await ownerB.post("/partners", { name: "Pemasok B", kind: "company", companyId: coB }).expect(201)
    ).body.id;
    const account = (accountNumber: string) => ({
      bankName: "BCA",
      accountNumber,
      accountHolder: "Pemasok B",
      isDefault: true,
      active: true,
    });
    const url = `/partners/${partner}/bank-accounts`;
    const [row] = (await ownerB.post(url, account("1112223334")).expect(201)).body;
    await adminA.get(url).expect(404);
    await adminA.post(url, account("9999999999")).expect(404);
    await adminA.put(`${url}/${row.id}`, account("9999999999")).expect(404);
    await adminA.delete(`${url}/${row.id}`).expect(404);
    await adminA.get(`/partners/${partner}/credit`).expect(404);
    await adminA.put(`/partners/${partner}/credit`, { creditLimit: "1", dunningExcluded: false }).expect(404);
    const after = (await ownerB.get(url).expect(200)).body;
    expect(after.map((r: { accountNumber: string }) => r.accountNumber)).toEqual(["1112223334"]);

    // Kontak bersama tetap bisa dipakai semua perusahaan.
    const shared = (await owner.post("/partners", { name: "Bersama", kind: "company" }).expect(201)).body;
    if (!shared.companyId)
      await adminA.post(`/partners/${shared.id}/bank-accounts`, account("555666777")).expect(201);

    const uom = (await ownerB.get("/uoms")).body.items[0];
    const product = (
      await ownerB.post("/products", { name: "Barang B", type: "service", uomId: uom?.id, listPrice: "1000" })
    ).body;
    const order = await ownerB.post("/sale-orders", {
      partnerId: partner,
      dateOrder: "2026-12-01",
      lines: [{ productId: product.id, name: "Barang", quantity: "1", priceUnit: "1000" }],
    });
    expect(order.status, JSON.stringify(order.body)).toBe(201);
    await ownerB.get(`/sale-orders/${order.body.id}/credit-check`).expect(200);
    await adminA.get(`/sale-orders/${order.body.id}/credit-check`).expect(404);
  });

  describe("kata sandi", () => {
    it("ganti sendiri: sandi lama diperiksa, sesi lain dicabut, perangkat ini tetap masuk", async () => {
      await newUser("ganti@example.com", [staff], [coA]);
      const other = (await login("ganti@example.com", PW).expect(200)).body;
      const mine = client(app, (await login("ganti@example.com", PW).expect(200)).body.token);
      await mine.post("/auth/password/change", { currentPassword: "salah", password: NEW_PW }).expect(400);
      await mine.post("/auth/password/change", { currentPassword: PW, password: "pendek" }).expect(400);
      await mine.post("/auth/password/change", { currentPassword: PW, password: PW }).expect(400);
      // Token akses berpresisi detik: pastikan penggantian terjadi di detik berikutnya.
      await new Promise((r) => setTimeout(r, 1100));
      const next = (
        await mine.post("/auth/password/change", { currentPassword: PW, password: NEW_PW }).expect(200)
      ).body;
      await client(app, next.token).get("/auth/me").expect(200);
      await client(app, other.token).get("/auth/me").expect(401);
      await http().post("/auth/refresh").send({ refreshToken: other.refreshToken }).expect(401);
      await http().post("/auth/refresh").send({ refreshToken: next.refreshToken }).expect(200);
      await login("ganti@example.com", PW).expect(401);
      await login("ganti@example.com", NEW_PW).expect(200);
    });

    it("lupa kata sandi: jawaban sama untuk akun tak terdaftar, tautan sekali pakai", async () => {
      await newUser("lupa@example.com", [staff], [coA]);
      const forgot = (email: string) =>
        http().post("/auth/password/forgot").send({ tenantSlug: owner.slug, email }).expect(204);
      await forgot("tidak-ada@example.com");
      await forgot("lupa@example.com");
      await expect.poll(() => resetToken("lupa@example.com")).toBeTruthy();
      const first = resetToken("lupa@example.com");
      await forgot("lupa@example.com");
      await expect.poll(() => resetToken("lupa@example.com") !== first).toBe(true);
      const token = resetToken("lupa@example.com");
      expect(resetToken("tidak-ada@example.com")).toBeUndefined();

      const reset = (t: string | undefined, password: string) =>
        http().post("/auth/password/reset").send({ token: t, password });
      await reset(first, NEW_PW).expect(410); // diganti permintaan yang lebih baru
      await reset(token, "pendek").expect(400);
      await reset(token, "lupa@example.com1").expect(400); // memuat email; tautan tidak hangus
      await reset(token, NEW_PW).expect(204);
      await reset(token, PW).expect(410);
      await login("lupa@example.com", PW).expect(401);
      await login("lupa@example.com", NEW_PW).expect(200);
    });

    it("tautan dari admin hanya untuk akun yang boleh dikelolanya", async () => {
      const inA = await newUser("di-a@example.com", [staff], [coA]);
      const inB = await newUser("di-b@example.com", [staff], [coB]);
      const res = await adminA.post(`/users/${inA}/reset-password`).expect(200);
      expect(res.body).toEqual({ sent: true, email: "di-a@example.com" }); // tautan tidak ikut dikembalikan
      expect(resetToken("di-a@example.com")).toBeTruthy();
      // Pemilik tercatat hanya di PT A, tetapi berhak atas semua perusahaan.
      const ownerId = (await owner.get("/auth/me")).body.userId;
      for (const action of ["reset-password", "reset-2fa", "deactivate"])
        await adminA.post(`/users/${ownerId}/${action}`).expect(403);
      await adminAInB.post(`/users/${inB}/reset-password`).expect(403);
    });
  });
});
