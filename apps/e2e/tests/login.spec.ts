import { expect, test } from "./support.js";

test("masuk lewat form, beranda & pencarian Ctrl K", async ({ page, tenant, problems }) => {
  void problems;
  await page.goto("/login");
  await page.getByLabel("Kode perusahaan").fill(tenant.slug);
  await page.getByLabel("Email").fill(tenant.email);
  await page.getByLabel("Password").fill(tenant.password);
  await page.getByRole("button", { name: "Masuk", exact: true }).click();
  await page.waitForURL((u) => !u.pathname.startsWith("/login"), { timeout: 60_000 });
  await expect(page.getByRole("button", { name: "Cari", exact: true })).toBeVisible();

  // Palet perintah: cari menu & data.
  await page.keyboard.press("Control+k");
  const search = page.getByRole("combobox").or(page.getByPlaceholder(/Cari/)).first();
  await search.fill("Pesanan Penjualan");
  await expect(page.getByRole("option").first()).toBeVisible();
  await page.keyboard.press("Escape");
});

test("salah kata sandi ditolak dengan pesan", async ({ page, tenant, problems }) => {
  void problems;
  await page.goto("/login");
  await page.getByLabel("Kode perusahaan").fill(tenant.slug);
  await page.getByLabel("Email").fill(tenant.email);
  await page.getByLabel("Password").fill("salah-sekali");
  await page.getByRole("button", { name: "Masuk", exact: true }).click();
  await expect(page.getByRole("alert")).toBeVisible();
  expect(page.url()).toContain("/login");
});

test("tombol masuk mati sebelum JavaScript siap: kata sandi tidak terkirim lewat URL", async ({
  browser,
}) => {
  const context = await browser.newContext({ javaScriptEnabled: false });
  const page = await context.newPage();
  for (const path of ["/login", "/signup", "/forgot-password", "/portal/login"]) {
    await page.goto(path);
    await expect(page.locator("form button.primary")).toBeDisabled();
  }
  await context.close();
});

test("ganti kata sandi, lalu lupa kata sandi & tautan rusak", async ({ page, tenant, problems }) => {
  void problems;
  const next = "Zr4!mtpLxu88";
  const signIn = async (password: string) => {
    await page.goto("/login");
    await page.getByLabel("Kode perusahaan").fill(tenant.slug);
    await page.getByLabel("Email").fill(tenant.email);
    await page.getByLabel("Password").fill(password);
    await page.getByRole("button", { name: "Masuk", exact: true }).click();
    await page.waitForURL((u) => !u.pathname.startsWith("/login"), { timeout: 60_000 });
    // Aplikasi selesai dimuat dulu; pindah halaman di tengah pemuatan membuat hasilnya bergantung pada kecepatan mesin.
    await expect(page.getByRole("navigation").first()).toBeVisible();
    await page.waitForLoadState("networkidle");
  };
  // Sesi dihapus dari halaman publik: di halaman aplikasi, permintaan yang masih berjalan akan ditolak dan mengalihkan
  // ke /login bersamaan dengan navigasi test.
  const forgetSession = async () => {
    await page.goto("/reset-password");
    await page.evaluate(() => localStorage.clear());
  };
  await signIn(tenant.password);
  await page.goto("/settings/security");
  await page.getByLabel("Kata sandi saat ini").fill("bukan-ini");
  await page.getByLabel("Kata sandi baru", { exact: true }).fill(next);
  await page.getByLabel("Ulangi kata sandi baru").fill(next);
  await page.getByRole("button", { name: "Ganti kata sandi" }).click();
  await expect(page.getByText("Kata sandi saat ini salah")).toBeVisible();
  await page.getByLabel("Kata sandi saat ini").fill(tenant.password);
  await page.getByRole("button", { name: "Ganti kata sandi" }).click();
  await expect(page.getByText("Kata sandi diganti.")).toBeVisible();

  // Perangkat ini tetap masuk dengan sesi baru.
  await page.reload();
  await expect(page.getByRole("heading", { name: "Sesi login aktif" })).toBeVisible();

  await forgetSession();
  await signIn(next);

  await forgetSession();
  await page.goto(`/login?tenant=${tenant.slug}`);
  await page.getByRole("link", { name: "Lupa kata sandi?" }).click();
  // Tunggu halamannya berganti: halaman masuk punya kolom yang sama, isian di sana akan hilang.
  await expect(page.getByRole("heading", { name: "Lupa kata sandi" })).toBeVisible();
  await expect(page.getByLabel("Kode perusahaan")).toHaveValue(tenant.slug);
  await page.getByLabel("Email").fill(tenant.email);
  await page.getByRole("button", { name: "Kirim tautan" }).click();
  await expect(page.getByText("tautan atur ulang sudah dikirim")).toBeVisible();

  await page.goto("/reset-password#token=tautan-yang-sudah-tidak-berlaku");
  await page.getByLabel("Kata sandi baru", { exact: true }).fill(next);
  await page.getByLabel("Ulangi kata sandi baru").fill(next);
  await page.getByRole("button", { name: "Simpan kata sandi" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Tautan tidak valid" })).toBeVisible();
});

/**
 * Skrip tema di <head> harus dikirim sebagai teks. Bila berupa rujukan ke berkas JS ("$2"), <head> menunggu berkas itu
 * saat hidrasi dan sesekali memicu galat React #418.
 */
test("skrip tema di <head> tidak menunggu berkas JS", async ({ request }) => {
  const html = await (await request.get("/login")).text();
  const sent = [...html.matchAll(/__html\\":\\"(.{0,12})/g)].map((m) => m[1]);
  expect(sent.length).toBeGreaterThan(0);
  for (const start of sent) expect(start).not.toMatch(/^\$/);
});
