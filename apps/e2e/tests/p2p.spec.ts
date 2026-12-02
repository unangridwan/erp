import { salesSetup } from "./fixtures.js";
import { expect, signIn, test } from "./support.js";

/** Procure-to-Pay lewat layar: konfirmasi PO → validasi penerimaan → tagihan → posting. */
test("procure-to-pay", async ({ page, tenant, problems }) => {
  void problems;
  const s = await salesSetup(tenant);
  const po = await tenant.call<{ id: string }>("/purchase-orders", "POST", {
    partnerId: s.vendor,
    dateOrder: s.today,
    lines: [{ productId: s.product, quantity: "10", priceUnit: "60000" }],
  });
  await signIn(page, tenant);
  await page.goto(`/purchase/orders/${po.id}`);
  await page.getByRole("button", { name: "Konfirmasi pesanan" }).click();
  const dialog = page.getByRole("dialog");
  if (await dialog.isVisible().catch(() => false)) await dialog.getByRole("button").last().click();
  const receipt = page.getByRole("link", { name: /\/IN\// }).first();
  await expect(receipt).toBeVisible();
  await receipt.click();
  await page.waitForURL(/\/inventory\/pickings\//);
  await page.getByRole("button", { name: "Validasi", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Validasi", exact: true }).click();
  await expect(page.getByText(/Selesai/).first()).toBeVisible();

  await page.goto(`/purchase/orders/${po.id}`);
  await page.getByRole("button", { name: "Buat tagihan" }).click();
  const billDialog = page.getByRole("dialog");
  if (await billDialog.isVisible().catch(() => false)) await billDialog.getByRole("button").last().click();
  await page.waitForURL(/\/accounting\/moves\//);
  await page.getByRole("button", { name: "Posting", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Posting", exact: true }).click();
  await expect(page.getByRole("button", { name: "Catat pembayaran" })).toBeVisible();

  const moveId = page.url().split("/").pop()!;
  expect(await tenant.call<{ moveType: string; state: string }>(`/moves/${moveId}`)).toMatchObject({
    moveType: "in_invoice",
    state: "posted",
  });
});
