import { salesSetup } from "./fixtures.js";
import { expect, signIn, test } from "./support.js";

/** Order-to-Cash lewat layar: konfirmasi SO → validasi pengiriman → faktur → posting → pembayaran → lunas. */
test("order-to-cash", async ({ page, tenant, problems }) => {
  void problems;
  const s = await salesSetup(tenant, { stock: 20 });
  const so = await tenant.call<{ id: string; name: string }>("/sale-orders", "POST", {
    partnerId: s.customer,
    dateOrder: s.today,
    lines: [{ productId: s.product, quantity: "3" }],
  });
  await signIn(page, tenant);
  await page.goto(`/sales/orders/${so.id}`);
  await page.getByRole("button", { name: "Konfirmasi", exact: true }).click();
  const confirmDialog = page.getByRole("dialog");
  if (await confirmDialog.isVisible().catch(() => false))
    await confirmDialog.getByRole("button", { name: /konfirmasi/i }).click();
  const delivery = page.getByRole("link", { name: /\/OUT\// }).first();
  await expect(delivery).toBeVisible();

  await delivery.click();
  await page.waitForURL(/\/inventory\/pickings\//);
  await page.getByRole("button", { name: "Validasi", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Validasi", exact: true }).click();
  await expect(page.getByText(/Selesai/).first()).toBeVisible();

  await page.goto(`/sales/orders/${so.id}`);
  await page.getByRole("button", { name: "Buat faktur", exact: true }).click();
  await page.getByRole("button", { name: "Buat draft faktur" }).click();
  await page.waitForURL(/\/accounting\/moves\//);
  await page.getByRole("button", { name: "Posting", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Posting", exact: true }).click();
  await expect(page.getByRole("button", { name: "Catat pembayaran" })).toBeVisible();
  await page.getByRole("button", { name: "Catat pembayaran" }).click();
  await expect(page.getByText(/Lunas/).first()).toBeVisible();

  const moveId = page.url().split("/").pop()!;
  const move = await tenant.call<{ paymentState: string; state: string }>(`/moves/${moveId}`);
  expect(move).toMatchObject({ state: "posted", paymentState: "paid" });
});
