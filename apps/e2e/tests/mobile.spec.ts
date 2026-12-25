import { salesSetup } from "./fixtures.js";
import { expect, overflowX, signIn, test } from "./support.js";

test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

/** Tampilan ponsel: beranda, layar kasir, dokumen, dan daftar pesanan tidak meluap ke samping. */
test("ponsel: halaman utama tidak meluap", async ({ page, tenant, problems }) => {
  void problems;
  const s = await salesSetup(tenant, { stock: 5 });
  const wh = (await tenant.call<{ items: { id: string }[] }>("/warehouses")).items[0]!;
  const journals = (await tenant.call<{ items: { id: string; code: string }[] }>("/journals")).items;
  const config = await tenant.call<{ id: string }>("/pos-configs", "POST", {
    name: "Toko HP",
    warehouseId: wh.id,
  });
  await tenant.call(`/pos-configs/${config.id}/payment-methods`, "PUT", {
    methods: [{ name: "Tunai", kind: "cash", journalId: journals.find((j) => j.code === "CSH1")!.id }],
  });
  const session = await tenant.call<{ id: string }>("/pos/sessions", "POST", {
    configId: config.id,
    openingCash: 0,
  });
  await tenant.call("/dms/folders", "POST", { name: "SOP" });
  void s;

  await signIn(page, tenant);
  for (const path of [
    "/",
    "/sales/orders",
    "/pos",
    `/pos/register/${session.id}`,
    "/dms",
    "/payroll/settings",
    "/me/work",
  ]) {
    await page.goto(path);
    await page.waitForLoadState("networkidle");
    // Tabel tarif baru muncul setelah pengaturan termuat.
    if (path === "/payroll/settings")
      await expect(page.getByText("Hari kerja", { exact: true })).toBeVisible();
    expect(await overflowX(page), `${path} meluap`).toBeLessThanOrEqual(1);
  }
  await expect(page.getByRole("heading", { name: "Pekerjaan Saya" })).toBeVisible();
});
