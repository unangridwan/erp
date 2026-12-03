import { expect, signIn, test } from "./support.js";

/** Navigasi kiri: rel ikon, peluncur "Semua aplikasi", saring menu, sematan, breadcrumb, mode ringkas. */
test("navigasi: peluncur, saring & sematan menu, breadcrumb", async ({ page, tenant, problems }) => {
  void problems;
  await signIn(page, tenant);
  await page.goto("/");
  const nav = page.getByRole("complementary", { name: "Navigasi utama" });

  // Peluncur: cari aplikasi lalu Enter membuka aplikasi pertama yang cocok.
  await nav.getByRole("button", { name: "Semua aplikasi" }).click();
  const launcher = page.getByRole("dialog", { name: "Semua aplikasi" });
  await expect(launcher.getByRole("heading", { name: "SDM" })).toBeVisible();
  await launcher.getByLabel("Cari aplikasi").fill("kehadiran");
  await page.keyboard.press("Enter");
  await expect(launcher).toBeHidden();
  await expect(nav.locator(".side-title")).toHaveText("Kehadiran & Cuti");

  // Halaman di bawah /hr dikenali sebagai aplikasi yang paling spesifik.
  await page.goto("/hr/leaves");
  await expect(nav.locator(".side-title")).toHaveText("Kehadiran & Cuti");
  await expect(page.locator(".top-title")).toContainText("Pengajuan Cuti");
  await page.goto("/hr/recruitment");
  await expect(nav.locator(".side-title")).toHaveText("Talenta");

  // Saring menu lintas grup.
  await page.goto("/employees");
  await nav.getByLabel("Saring menu").fill("organisasi");
  await expect(nav.locator(".side-nav .side-link")).toHaveCount(1);
  await nav.getByLabel("Saring menu").press("Enter");
  await page.waitForURL(/\/hr\/org-chart/);

  // Sematkan menu: muncul di grup "Disematkan" dan bertahan setelah muat ulang.
  await nav.getByLabel("Saring menu").fill("");
  await nav.getByRole("button", { name: "Sematkan Departemen" }).click();
  await expect(nav.locator(".side-pinned")).toContainText("Departemen");
  await page.reload();
  await expect(nav.locator(".side-pinned")).toContainText("Departemen");

  // Mode ringkas: panel menu disembunyikan, rel tetap ada.
  await nav.getByRole("button", { name: "Sembunyikan menu" }).click();
  await expect(page.locator(".app.side-collapsed")).toBeVisible();
  await expect(nav.getByRole("link", { name: "Beranda" })).toBeVisible();
  await nav.getByRole("button", { name: "Tampilkan menu" }).click();
  await expect(page.locator(".app.side-collapsed")).toHaveCount(0);
});
