import type { INestApplication } from "@nestjs/common";
import { eq, schema } from "@erp/db";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import webpush from "web-push";
import { businessToday } from "@erp/shared";
import { TenantDb } from "../src/common/database.js";
import { PushSender, type PushTarget } from "../src/notifications/push.js";
import { client, createApp, hasDb, signup } from "./helpers.js";

type Api = ReturnType<typeof client>;

/** Transport palsu: mencatat kiriman; endpoint berakhiran `/gone` ditolak 410. */
class FakeTransport {
  sent: { endpoint: string; payload: { title: string; body: string; link: string; tag: string } }[] = [];
  async send(target: PushTarget, payload: string) {
    if (target.endpoint.endsWith("/gone")) throw Object.assign(new Error("Gone"), { statusCode: 410 });
    this.sent.push({ endpoint: target.endpoint, payload: JSON.parse(payload) });
  }
}

const sub = (id: string) => ({
  endpoint: `https://push.example.com/send/${id}`,
  keys: { p256dh: `B${"x".repeat(86)}`, auth: "a".repeat(22) },
});

describe.skipIf(!hasDb)("Notifikasi push web", { timeout: 60_000 }, () => {
  let app: INestApplication;
  let a: Api & { slug: string };
  let tenantId = "";
  let order = "";
  const fake = new FakeTransport();
  const users: Record<string, { id: string; api: Api }> = {};

  beforeAll(async () => {
    const keys = webpush.generateVAPIDKeys();
    process.env.VAPID_PUBLIC_KEY = keys.publicKey;
    process.env.VAPID_PRIVATE_KEY = keys.privateKey;
    app = await createApp();
    (app.get(PushSender) as unknown as { transport: FakeTransport }).transport = fake;
    a = await signup(app, "push");
    const me = (await a.get("/auth/me")).body;
    tenantId = me.tenantId;
    const role = (
      await a.post("/roles", { code: "jual", name: "Jual", permissions: ["sales.read"] }).expect(201)
    ).body.id;
    for (const key of ["sari", "gani"]) {
      const id = (
        await a
          .post("/users", {
            name: key,
            email: `${key}@example.com`,
            password: "rahasia123",
            roleIds: [role],
            companyIds: [me.activeCompanyId],
          })
          .expect(201)
      ).body.id as string;
      const token = (
        await request(app.getHttpServer())
          .post("/auth/login")
          .send({ tenantSlug: a.slug, email: `${key}@example.com`, password: "rahasia123" })
          .expect(200)
      ).body.token as string;
      users[key] = { id, api: client(app, token) };
    }
    const customer = (await a.post("/partners", { name: "PT Push", isCustomer: true }).expect(201)).body.id;
    const uom = (await a.get("/uoms?q=Pcs").expect(200)).body.items[0].id;
    const product = (
      await a
        .post("/products", { sku: "PS", productType: "service", name: "Jasa", uomId: uom, salePrice: "100" })
        .expect(201)
    ).body.id;
    order = (
      await a
        .post("/sale-orders", {
          partnerId: customer,
          dateOrder: businessToday(),
          lines: [{ productId: product, quantity: 1, priceUnit: 100 }],
        })
        .expect(201)
    ).body.id;
  });

  afterAll(async () => {
    delete process.env.VAPID_PUBLIC_KEY;
    delete process.env.VAPID_PRIVATE_KEY;
    await app?.close();
  });

  const pushStates = () =>
    app
      .get(TenantDb)
      .runAs(tenantId, (tx) =>
        tx
          .select({ state: schema.notifications.pushState, kind: schema.notifications.kind })
          .from(schema.notifications)
          .where(eq(schema.notifications.userId, users.sari!.id)),
      );

  it("langganan perangkat: simpan, status, pindah pemilik, hapus hanya milik sendiri", async () => {
    const sari = users.sari!.api;
    const status = (await sari.get("/me/push").expect(200)).body;
    expect(status).toMatchObject({ subscriptions: 0, kinds: ["approval", "mention", "reminder", "alert"] });
    expect(status.publicKey).toBe(process.env.VAPID_PUBLIC_KEY);
    await sari.post("/me/push/subscriptions", { ...sub("s1"), endpoint: "http://x.test/a" }).expect(400);
    await sari.post("/me/push/subscriptions", sub("s1")).expect(201);
    await sari.post("/me/push/subscriptions", sub("s1")).expect(201);
    await sari.post("/me/push/subscriptions", sub("shared")).expect(201);
    expect((await sari.get("/me/push").expect(200)).body.subscriptions).toBe(2);
    // Perangkat yang sama dipakai pengguna lain: langganan pindah pemilik.
    await users.gani!.api.post("/me/push/subscriptions", sub("shared")).expect(201);
    expect((await sari.get("/me/push").expect(200)).body.subscriptions).toBe(1);
    expect(
      (
        await users
          .gani!.api.delete("/me/push/subscriptions")
          .send({ endpoint: sub("s1").endpoint })
          .expect(200)
      ).body.removed,
    ).toBe(0);
  });

  it("sebutan masuk antrean push sesuai preferensi; pengirim mengirim payload & membuang langganan 410", async () => {
    const sari = users.sari!.api;
    await a
      .post(`/activity/sale_order/${order}/comments`, {
        message: "@sari cek harga",
        mentions: [users.sari!.id],
      })
      .expect(201);
    expect((await pushStates()).filter((s) => s.state === "pending")).toHaveLength(1);
    const sender = app.get(PushSender);
    expect(await sender.flush([tenantId])).toBe(1);
    expect(fake.sent.at(-1)).toMatchObject({
      endpoint: sub("s1").endpoint,
      payload: { link: `/sales/orders/${order}` },
    });
    expect(fake.sent.at(-1)!.payload.title).toContain("menyebut Anda");
    expect((await pushStates()).every((s) => s.state !== "pending")).toBe(true);

    // Kelompok sebutan dimatikan: tidak dikirim sebagai push.
    const settings = (await sari.get("/me/notification-settings").expect(200)).body;
    await sari
      .put("/me/notification-settings", { email: settings.email, pushKinds: ["approval"] })
      .expect(200);
    await a
      .post(`/activity/sale_order/${order}/comments`, { message: "@sari lagi", mentions: [users.sari!.id] })
      .expect(201);
    expect((await pushStates()).filter((s) => s.state === "pending")).toHaveLength(0);
    await sari
      .put("/me/notification-settings", { email: settings.email, pushKinds: ["mention"] })
      .expect(200);

    // Layanan push menolak (410): langganan dihapus.
    await sari.post("/me/push/subscriptions", sub("gone")).expect(201);
    const before = fake.sent.length;
    const res = (await sari.post("/me/push/test").expect(200)).body;
    expect(res).toEqual({ devices: 2, sent: 1 });
    expect(fake.sent.length).toBe(before + 1);
    expect(fake.sent.at(-1)!.payload.title).toBe("Notifikasi uji");
    expect((await sari.get("/me/push").expect(200)).body.subscriptions).toBe(1);

    await sari
      .delete("/me/push/subscriptions")
      .send({ endpoint: sub("s1").endpoint })
      .expect(200);
    expect((await sari.get("/me/push").expect(200)).body.subscriptions).toBe(0);
  });
});
