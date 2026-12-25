import { salesSetup } from "./fixtures.js";
import { API, expect, signIn, test } from "./support.js";

/** Isian angka berformat Indonesia, klik ganda, dan jawaban server yang datang terlambat. */
test("angka format Indonesia tersimpan benar di form produk", async ({ page, tenant, problems }) => {
  void problems;
  const s = await salesSetup(tenant);
  await signIn(page, tenant);
  await page.goto(`/products/${s.product}`);
  const price = page.locator('input[name="salePrice"]');
  await price.fill("15.000");
  await price.blur();
  await expect(price).toHaveValue("15.000");
  await page.getByRole("button", { name: "Simpan", exact: true }).first().click();
  const saved = () => tenant.call<{ salePrice: string }>(`/products/${s.product}`).then((p) => p.salePrice);
  await expect.poll(async () => Number(await saved())).toBe(15000);
  await price.fill("1.250.500,75");
  await price.blur();
  await expect(price).toHaveValue("1.250.500,75");
  await page.getByRole("button", { name: "Simpan", exact: true }).first().click();
  await expect.poll(async () => Number(await saved())).toBe(1250500.75);
  // Pindah dengan Tab memilih seluruh isi: ketikan baru mengganti angka lama, bukan menempel padanya.
  await price.press("Shift+Tab");
  await page.keyboard.press("Tab");
  await expect(price).toBeFocused();
  await page.keyboard.type("275000");
  await expect(price).toHaveValue("275000");
  await price.blur();
  await expect(price).toHaveValue("275.000");
  // Klik lalu tambah satu angka di akhir.
  await price.click();
  await page.keyboard.press("End");
  await page.keyboard.type("0");
  await price.blur();
  await expect(price).toHaveValue("2.750.000");
  // Menyunting di tengah: hapus "5" pada "2.750.000".
  await price.click();
  await page.keyboard.press("Home");
  for (let i = 0; i < 4; i++) await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Backspace");
  await expect(price).toHaveValue("270000");
  await page.keyboard.type("1");
  await expect(price).toHaveValue("2710000");
  await price.blur();
  await expect(price).toHaveValue("2.710.000");
  // Bukan angka: form tidak terkirim.
  await price.fill("seribu");
  await expect(price).toHaveAttribute("aria-invalid", "true");
});

test("klik ganda pembayaran & peluang hanya membuat satu data", async ({ page, tenant, problems }) => {
  void problems;
  const s = await salesSetup(tenant);
  await signIn(page, tenant);
  await page.goto("/accounting/payments");
  await page.locator('select[name="partnerId"]').selectOption(s.customer);
  await page.getByLabel("Jumlah *").fill("2.500.000");
  await page.getByRole("button", { name: "Catat pembayaran" }).dblclick();
  const payments = () =>
    tenant
      .call<{ items?: { amount: string }[] } | { amount: string }[]>("/payments")
      .then((r) => (Array.isArray(r) ? r : (r.items ?? [])).map((p) => Number(p.amount)));
  await expect.poll(payments).toEqual([2500000]);
  await page.waitForTimeout(1000);
  expect(await payments()).toEqual([2500000]);

  await page.goto("/crm/pipeline");
  await page.locator(".kanban-col").first().waitFor();
  await page.locator(".kanban-col").first().getByRole("button").first().click();
  await page.getByPlaceholder("Nama peluang").fill("Peluang ganda");
  await page.getByPlaceholder("Pendapatan harapan").fill("12.500.000");
  await page.getByRole("button", { name: "Tambah", exact: true }).dblclick();
  const leads = () =>
    tenant
      .call<{ items: { expectedRevenue: string }[] }>("/leads?leadType=opportunity")
      .then((r) => r.items.map((x) => Number(x.expectedRevenue)));
  await expect.poll(leads).toEqual([12500000]);
  await page.waitForTimeout(1000);
  expect(await leads()).toEqual([12500000]);
});

test("rekap PPN: jawaban bulan lama tidak menimpa bulan yang dipilih", async ({ page, tenant, problems }) => {
  void problems;
  await signIn(page, tenant);
  await page.route(`${API}/tax/vat-report?**`, async (route) => {
    const month = Number(new URL(route.request().url()).searchParams.get("month"));
    const res = await route.fetch();
    const body = await res.json();
    body.outputVat.issued = String(month * 1111);
    // Januari dijawab paling akhir.
    if (month === 1) await new Promise((r) => setTimeout(r, 1500));
    await route.fulfill({ response: res, json: body });
  });
  await page.goto("/tax/vat");
  const period = page.getByLabel("Masa pajak");
  await period.fill("2026-01");
  await period.fill("2026-02");
  await page.waitForTimeout(2500);
  await expect(page.locator(".cards .price").first()).toContainText("2.222");
});

test("kasir: jumlah desimal, diskon, dan 502 tidak menggandakan transaksi", async ({ page, tenant }) => {
  const s = await salesSetup(tenant, { stock: 10 });
  const wh = (await tenant.call<{ items: { id: string }[] }>("/warehouses")).items[0]!;
  const journals = (await tenant.call<{ items: { id: string; code: string }[] }>("/journals")).items;
  const config = await tenant.call<{ id: string }>("/pos-configs", "POST", {
    name: "Toko Desimal",
    warehouseId: wh.id,
  });
  await tenant.call(`/pos-configs/${config.id}/payment-methods`, "PUT", {
    methods: [{ name: "Tunai", kind: "cash", journalId: journals.find((j) => j.code === "CSH1")!.id }],
  });
  await signIn(page, tenant);
  await page.goto("/pos");
  await page.getByRole("button", { name: "Buka sesi" }).click();
  await page.getByLabel("Saldo awal kas di laci").fill("500.000");
  await page.getByRole("button", { name: "Buka kasir" }).click();
  await page.waitForURL(/\/pos\/register\//);
  const sessions = await tenant.call<{ id: string; openingCash: string }[]>("/pos/sessions");
  expect(Number(sessions[0]!.openingCash)).toBe(500000);

  const search = page.getByLabel("Cari atau pindai barcode");
  await search.fill("8990001112223");
  await search.press("Enter");
  const qty = page.getByLabel("Jumlah", { exact: true });
  await qty.fill("");
  await expect(qty).toBeVisible(); // mengosongkan jumlah tidak menghapus baris
  await expect(page.getByRole("button", { name: "Bayar", exact: true })).toBeDisabled();
  await qty.pressSequentially("1,5");
  await page.locator(".pos-disc input").pressSequentially("2,5");
  await expect(page.locator(".pos-total-row strong")).toHaveText("146.250");

  // Server menyimpan transaksi, tetapi proxy menjawab 502.
  let failed = false;
  await page.route(`${API}/pos/orders`, async (route) => {
    if (failed || route.request().method() !== "POST") return route.continue();
    failed = true;
    await route.fetch();
    await route.fulfill({
      status: 502,
      body: "Bad gateway",
      headers: { "access-control-allow-origin": "*" },
    });
  });
  await page.getByRole("button", { name: "Bayar", exact: true }).click();
  await page.getByLabel("Nominal").fill("150.000");
  await page.getByRole("button", { name: "Selesaikan" }).click();
  await expect(page.getByText("Transaksi berhasil")).toBeVisible();
  await page.getByRole("button", { name: "Transaksi baru" }).click();
  const sync = page.getByRole("button", { name: "Kirim sekarang" });
  await expect(page.locator(".pos-sync")).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(page.locator(".pos-sync")).toHaveCount(0);
  await expect(sync).toHaveCount(0);
  const after = await tenant.call<{ orders: number; amountTotal: string }[]>("/pos/sessions");
  expect(after[0]!.orders).toBe(1);
  expect(s.product).toBeTruthy();
});
