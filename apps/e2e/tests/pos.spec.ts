import { salesSetup } from "./fixtures.js";
import { expect, signIn, test } from "./support.js";

/** Kasir: buka sesi → pindai barcode → bayar tunai → struk → tutup kasir dengan selisih → jurnal ringkasan. */
test("kasir: transaksi tunai sampai tutup sesi", async ({ page, tenant, problems }) => {
  void problems;
  const s = await salesSetup(tenant, { stock: 10 });
  const wh = (await tenant.call<{ items: { id: string }[] }>("/warehouses")).items[0]!;
  const journals = (await tenant.call<{ items: { id: string; code: string }[] }>("/journals")).items;
  const config = await tenant.call<{ id: string }>("/pos-configs", "POST", {
    name: "Toko E2E",
    warehouseId: wh.id,
  });
  await tenant.call(`/pos-configs/${config.id}/payment-methods`, "PUT", {
    methods: [{ name: "Tunai", kind: "cash", journalId: journals.find((j) => j.code === "CSH1")!.id }],
  });

  await signIn(page, tenant);
  await page.goto("/pos");
  await page.getByRole("button", { name: "Buka sesi" }).click();
  await page.getByLabel("Saldo awal kas di laci").fill("100000");
  await page.getByRole("button", { name: "Buka kasir" }).click();
  await page.waitForURL(/\/pos\/register\//);

  const search = page.getByLabel("Cari atau pindai barcode");
  await search.fill("8990001112223");
  await search.press("Enter");
  await search.fill("8990001112223");
  await search.press("Enter");
  await expect(page.locator(".pos-total-row strong")).toHaveText("200.000");
  await page.getByRole("button", { name: "Bayar", exact: true }).click();
  await page.getByLabel("Nominal").fill("250000");
  await page.getByRole("button", { name: "Selesaikan" }).click();
  await expect(page.getByText("Transaksi berhasil")).toBeVisible();
  await expect(page.locator(".pos-change")).toContainText("50.000");
  await page.getByRole("button", { name: "Transaksi baru" }).click();

  await page.getByRole("link", { name: /Tutup kasir/ }).click();
  await page.waitForURL(/\/pos\/sessions\//);
  await expect(page.getByText("Kas seharusnya")).toBeVisible();
  await page.getByLabel("Kas dihitung di laci").fill("299000");
  await page.getByRole("button", { name: "Tutup & buat jurnal" }).click();
  await expect(page.getByText("Ditutup", { exact: true })).toBeVisible();

  const sessions =
    await tenant.call<{ id: string; difference: string; moveId: string; orders: number }[]>("/pos/sessions");
  expect(sessions[0]).toMatchObject({ difference: "-1000.00", orders: 1 });
  expect(sessions[0]!.moveId).toBeTruthy();
  expect(s.product).toBeTruthy();
});
