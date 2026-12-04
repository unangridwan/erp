import { expect, overflowX, signIn, test } from "./support.js";

/**
 * Docs/Wiki: halaman dari template → perintah "/" (judul, checklist, tabel) & @mention → simpan otomatis →
 * muat ulang tetap tersimpan → sub-halaman di pohon → riwayat versi → tab Dokumen proyek. Diakhiri cek ponsel.
 */
test("docs: editor blok, simpan otomatis, sub-halaman & versi", async ({ page, tenant, problems }) => {
  void problems;
  const project = await tenant.call<{ id: string }>("/projects", "POST", { name: "Proyek Docs E2E" });

  await signIn(page, tenant);
  await page.goto("/docs");
  await page.getByRole("button", { name: "＋ Halaman baru" }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: /Notulen rapat/ })
    .click();
  await page.waitForURL(/\/docs\/[0-9a-f-]{36}/);
  const url = page.url();
  const editor = page.locator(".ProseMirror");
  await editor.waitFor();
  await page.getByRole("textbox", { name: "Judul halaman" }).fill("Rapat Kickoff E2E");

  await editor.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.press("Enter");
  await page.keyboard.type("/h2");
  await page.locator(".doc-suggest button.active").waitFor();
  await page.keyboard.press("Enter");
  await page.keyboard.type("Ringkasan E2E");
  await page.keyboard.press("Enter");
  await page.keyboard.type("/checklist");
  await page.locator(".doc-suggest button.active").waitFor();
  await page.keyboard.press("Enter");
  await page.keyboard.type("Kirim notulen ke ");
  await page.keyboard.type("@Admin");
  await page.locator(".doc-suggest button", { hasText: "Admin E2E" }).first().waitFor();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await page.keyboard.type("/tabel");
  await page.locator(".doc-suggest button.active").waitFor();
  await page.keyboard.press("Enter");
  await page.keyboard.type("Modul");
  await expect(page.locator(".doc-save-state.saved")).toBeVisible({ timeout: 10_000 });

  await page.reload();
  await editor.waitFor();
  await expect(page.getByRole("textbox", { name: "Judul halaman" })).toHaveValue("Rapat Kickoff E2E");
  await expect(editor).toContainText("Ringkasan E2E");
  await expect(editor).toContainText("@Admin E2E");
  await expect(editor.locator('ul[data-type="taskList"] li').first()).toBeVisible();
  await expect(editor.locator("table")).toContainText("Modul");

  // Sub-halaman lewat pohon.
  await page.getByRole("button", { name: /Sub-halaman baru di Rapat Kickoff E2E/ }).click({ force: true });
  await page
    .getByRole("dialog")
    .getByRole("button", { name: /Halaman kosong/ })
    .click();
  await page.waitForURL((u) => u.toString() !== url);
  await page.getByRole("textbox", { name: "Judul halaman" }).fill("Catatan teknis E2E");
  await expect(page.locator(".doc-save-state.saved")).toBeVisible({ timeout: 10_000 });
  await expect(page.locator(".docs-side .doc-tree-title", { hasText: "Catatan teknis E2E" })).toBeVisible();

  // Riwayat versi.
  await page.goto(url);
  await page.getByRole("button", { name: "Menu halaman" }).click();
  await page.getByRole("menuitem", { name: /Simpan versi sekarang/ }).click();
  await page.getByRole("button", { name: "Menu halaman" }).click();
  await page.getByRole("menuitem", { name: /Riwayat versi/ }).click();
  await expect(page.locator(".doc-version-preview .ProseMirror")).toContainText("Ringkasan E2E");
  await page.keyboard.press("Escape");

  // Tab Dokumen di proyek.
  await page.goto(`/projects/${project.id}?tab=docs`);
  await page.getByRole("button", { name: "＋ Halaman baru" }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: /Halaman kosong/ })
    .click();
  await page.locator(".ProseMirror").waitFor();
  await page.getByRole("textbox", { name: "Judul halaman" }).fill("Brief proyek E2E");
  await expect(page.locator(".doc-save-state.saved")).toBeVisible({ timeout: 10_000 });
  const pages = await tenant.call<{ title: string }[]>(`/docs/pages?projectId=${project.id}`);
  expect(pages.map((p) => p.title)).toContain("Brief proyek E2E");

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(url);
  await editor.waitFor();
  expect(await overflowX(page)).toBeLessThanOrEqual(0);
});
