import { salesSetup } from "./fixtures.js";
import { API, expect, overflowX, test } from "./support.js";

/** Portal pelanggan di ponsel: pesanan & faktur sebagai kartu, dan daftar panjang diringkas tanpa menyembunyikan tagihan. */
test("portal pelanggan di ponsel: tanpa geser ke samping", async ({ page, tenant, problems }) => {
  void problems;
  await page.setViewportSize({ width: 320, height: 700 });
  const s = await salesSetup(tenant);
  const ids: string[] = [];
  for (let i = 0; i < 12; i++) {
    const so = await tenant.call<{ id: string }>("/sale-orders", "POST", {
      partnerId: s.customer,
      dateOrder: s.today,
      lines: [{ productId: s.product, quantity: "1500" }],
    });
    await tenant.call(`/sale-orders/${so.id}/confirm`, "POST", {});
    ids.push(so.id);
  }
  const invite = await tenant.call<{ inviteUrl: string }>(
    `/partners/${s.customer}/portal-invite`,
    "POST",
    {},
  );
  const accept = await fetch(`${API}/portal/auth/accept`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      token: decodeURIComponent(invite.inviteUrl.split("#token=")[1]!),
      password: "Rahasia-Portal-2026",
    }),
  });
  const portal = (await accept.json()) as { token: string };
  await page.goto("/portal/login");
  await page.evaluate((t) => localStorage.setItem("erp.portal", t), portal.token);

  await page.goto("/portal");
  const orders = page.locator('a[href^="/portal/orders/"]');
  await expect(orders).toHaveCount(10);
  await page.getByRole("button", { name: "Tampilkan semua (12)" }).click();
  await expect(orders).toHaveCount(12);
  expect(await overflowX(page)).toBeLessThanOrEqual(0);

  await page.goto(`/portal/orders/${ids[0]}`);
  const table = page.locator("table.data-cards");
  await expect(table.locator("tr[data-total]").last()).toContainText("Total");
  expect(await overflowX(page)).toBeLessThanOrEqual(0);
  expect(await table.evaluate((t) => t.scrollWidth - t.parentElement!.clientWidth)).toBeLessThanOrEqual(0);
});
