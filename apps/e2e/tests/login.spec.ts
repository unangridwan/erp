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
