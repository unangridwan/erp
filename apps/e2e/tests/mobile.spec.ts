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

/** Baris dokumen di ponsel: tiap baris satu kartu selebar layar, bisa ditambah, diisi, dan disimpan tanpa geser ke samping. */
test("ponsel: baris pesanan diisi sebagai kartu", async ({ page, tenant, problems }) => {
  void problems;
  const s = await salesSetup(tenant);
  const order = await tenant.call<{ id: string }>("/sale-orders", "POST", {
    partnerId: s.customer,
    dateOrder: s.today,
    lines: [{ productId: s.product, quantity: "3" }],
  });

  await signIn(page, tenant);
  await page.goto(`/sales/orders/${order.id}`);
  const table = page.locator("table.lines");
  await expect(table.getByLabel("Kuantitas")).toHaveValue("3");
  await page.getByRole("button", { name: "+ Tambah baris" }).tap();
  await table.getByLabel("Produk").nth(1).selectOption(s.product);
  await table.getByLabel("Kuantitas").nth(1).fill("2");
  await table.getByLabel("Harga satuan").nth(1).fill("90.000");

  // Semua isian kartu terlihat di layar: tidak ada yang harus digeser.
  const outside = await table.evaluate(
    (t) =>
      [...t.querySelectorAll("input, select, button")].filter((e) => {
        const r = e.getBoundingClientRect();
        return r.width > 0 && (r.left < 0 || r.right > window.innerWidth);
      }).length,
  );
  expect(outside).toBe(0);
  const wrap = await table.evaluate((t) => t.scrollWidth - t.parentElement!.clientWidth);
  expect(wrap).toBeLessThanOrEqual(1);

  await page.getByRole("button", { name: "Simpan", exact: true }).first().tap();
  await expect
    .poll(async () =>
      (
        await tenant.call<{ lines: { quantity: string; priceUnit: string }[] }>(`/sale-orders/${order.id}`)
      ).lines.map((x) => [Number(x.quantity), Number(x.priceUnit)]),
    )
    .toEqual([
      [3, 100000],
      [2, 90000],
    ]);
  await page.reload();
  await table.getByRole("button", { name: "Hapus baris" }).first().tap();
  await expect(table.getByLabel("Kuantitas")).toHaveCount(1);
  await expect(table.getByLabel("Kuantitas")).toHaveValue("2");
});

/** Matriks hak akses di ponsel: semua kotak centang terlihat dan bisa disentuh tanpa geser ke samping. */
test("ponsel: hak akses peran dicentang dan disimpan", async ({ page, tenant, problems }) => {
  void problems;
  const role = await tenant.call<{ id: string }>("/roles", "POST", {
    code: "gudang_hp",
    name: "Gudang HP",
    permissions: [],
  });
  await signIn(page, tenant);
  await page.goto(`/settings/roles/${role.id}`);
  const matrix = page.locator(".perm-matrix");
  const accounting = matrix.locator("details", { has: page.getByText("Akuntansi", { exact: true }) }).first();
  await accounting.getByText("Akuntansi", { exact: true }).tap();
  const payment = accounting.locator("tr", { hasText: "Pembayaran" });
  await expect(payment).toBeVisible();

  const outside = await accounting.evaluate(
    (d) =>
      [...d.querySelectorAll("input")].filter((e) => {
        const r = e.getBoundingClientRect();
        return !r.width || r.left < 0 || r.right > window.innerWidth;
      }).length,
  );
  expect(outside).toBe(0);
  const wrap = await accounting.locator(".table-wrap").evaluate((w) => w.scrollWidth - w.clientWidth);
  expect(wrap).toBeLessThanOrEqual(1);

  // Tulisan di bawah kotak ikut bisa disentuh.
  await payment.getByText("Kelola").tap();
  await expect(payment.getByRole("checkbox", { name: "Akuntansi › Pembayaran › Kelola" })).toBeChecked();
  await page.getByRole("button", { name: "Simpan", exact: true }).first().tap();
  await expect
    .poll(async () => (await tenant.call<{ permissions: string[] }>(`/roles/${role.id}`)).permissions)
    .toEqual(["accounting.payments.manage"]);
});

/** Hak efektif di ponsel: menyentuh kotak menampilkan asal hak (peran, hak khusus, atau dicabut). */
test("ponsel: asal hak tampil saat kotak disentuh", async ({ page, tenant, problems }) => {
  void problems;
  const me = await tenant.call<{ activeCompanyId: string }>("/auth/me");
  const role = await tenant.call<{ id: string }>("/roles", "POST", {
    code: "staf_keu",
    name: "Staf Keuangan",
    permissions: ["accounting.read"],
  });
  const user = await tenant.call<{ id: string }>("/users", "POST", {
    name: "Rina",
    email: "rina@example.com",
    password: "Rahasia-E2E-2026",
    roleIds: [role.id],
    companyIds: [me.activeCompanyId],
  });
  await tenant.call(`/users/${user.id}/overrides`, "PUT", {
    overrides: [
      { permission: "accounting.budgets.manage", effect: "grant", companyId: null },
      { permission: "accounting.assets.read", effect: "deny", companyId: null },
    ],
  });

  await signIn(page, tenant);
  await page.goto(`/settings/users/${user.id}`);
  await page.getByText("Hak efektif").first().tap();
  const matrix = page.locator(".perm-matrix");
  const accounting = matrix.locator("details", { has: page.getByText("Akuntansi", { exact: true }) }).first();
  const note = matrix.locator(".perm-why");

  // Baris modul: keterangan tampil tanpa membuka modulnya.
  await accounting.getByRole("button", { name: "Akuntansi › Lihat: ya" }).tap();
  await expect(note).toHaveText("Lihat — Peran: Staf Keuangan");
  await expect(accounting).not.toHaveAttribute("open");

  await accounting.getByText("Akuntansi", { exact: true }).tap();
  await accounting.getByRole("button", { name: "Akuntansi › Anggaran › Kelola: ya" }).tap();
  await expect(note).toHaveText("Anggaran › Kelola — Hak khusus: Akuntansi › Anggaran › Kelola");
  await accounting.getByRole("button", { name: "Akuntansi › Aset tetap › Lihat: tidak" }).tap();
  await expect(note).toHaveText("Aset tetap › Lihat — Dicabut khusus untuk akun ini");
  expect(await overflowX(page)).toBeLessThanOrEqual(1);
  // Sentuh lagi untuk menutup.
  await accounting.getByRole("button", { name: "Akuntansi › Aset tetap › Lihat: tidak" }).tap();
  await expect(note).toHaveCount(0);
});
