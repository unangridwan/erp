import { expect, samplePdf, signIn, test } from "./support.js";

/** Dokumen: buat folder → unggah tarik & lepas → versi baru → tautan berbagi → unduh tanpa login. */
test("dokumen: unggah, versi, tautan berbagi publik", async ({ page, tenant, problems, browser }) => {
  void problems;
  await signIn(page, tenant);
  await page.goto("/dms");
  await page.getByRole("button", { name: "+ Folder" }).click();
  await page.getByLabel("Nama folder").fill("Legal & Perizinan");
  await page.getByRole("button", { name: "Simpan" }).click();
  await expect(page.locator(".dms-folder", { hasText: "Legal & Perizinan" })).toBeVisible();

  await page.locator(".drop-zone input[type=file]").setInputFiles({
    name: "Izin Usaha NIB.pdf",
    mimeType: "application/pdf",
    buffer: samplePdf("NIB versi 1"),
  });
  await page.getByRole("link", { name: "Izin Usaha NIB" }).click();
  await page.waitForURL(/\/dms\/documents\//);
  await expect(page.locator(".dms-preview iframe")).toBeVisible();

  await page.getByLabel("Catatan perubahan versi baru").fill("Perubahan alamat");
  await page.locator(".drop-zone input[type=file]").setInputFiles({
    name: "Izin Usaha NIB rev.pdf",
    mimeType: "application/pdf",
    buffer: samplePdf("NIB versi 2"),
  });
  await expect(page.getByText("Versi baru tersimpan")).toBeVisible();
  await expect(page.getByRole("cell", { name: /v2/ })).toBeVisible();

  await page.getByLabel("Kata sandi (opsional)").fill("rahasia-e2e");
  await page.getByRole("button", { name: "Buat tautan" }).click();
  await expect(page.getByText("Tautan dibuat dan disalin")).toBeVisible();
  const docId = page.url().split("/").pop()!;
  const shares = await tenant.call<{ path: string }[]>(`/dms/documents/${docId}/shares`);

  // Penerima tanpa login.
  const guest = await browser.newContext({ acceptDownloads: true });
  const p = await guest.newPage();
  await p.goto(shares[0]!.path);
  await expect(p.getByRole("heading", { name: "Dokumen dibagikan" })).toBeVisible();
  // Tautan berkata sandi tidak membuka nama dokumen sebelum kata sandi benar.
  await expect(p.getByText("Dokumen berkata sandi")).toBeVisible();
  await expect(p.getByText("Izin Usaha NIB")).toHaveCount(0);
  await p.getByLabel("Kata sandi").fill("salah-sandi");
  await p.getByRole("button", { name: "Unduh dokumen" }).click();
  await expect(p.getByText("Kata sandi salah.")).toBeVisible();
  await p.getByLabel("Kata sandi").fill("rahasia-e2e");
  const [download] = await Promise.all([
    p.waitForEvent("download"),
    p.getByRole("button", { name: "Unduh dokumen" }).click(),
  ]);
  expect(download.suggestedFilename()).toBe("Izin Usaha NIB rev.pdf");
  await guest.close();
});
