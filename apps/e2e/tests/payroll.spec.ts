import { businessToday } from "./dates.js";
import { expect, signIn, test } from "./support.js";

/** Payroll ringkas: karyawan berkontrak → payroll run → hitung ulang → posting → slip terlihat. */
test("payroll: hitung & posting", async ({ page, tenant, problems }) => {
  void problems;
  const period = businessToday().slice(0, 7);
  for (const [name, wage] of [
    ["Budi Santoso", 6_000_000],
    ["Sari Lestari", 7_500_000],
  ] as const)
    await tenant.call("/employees", "POST", {
      name,
      contract: { contractType: "pkwtt", dateStart: `${period.slice(0, 4)}-01-01`, wage },
    });
  const run = await tenant.call<{ id: string }>("/payroll-runs", "POST", {
    period,
    paymentDate: `${period}-25`,
  });

  await signIn(page, tenant);
  await page.goto(`/payroll/runs/${run.id}`);
  await expect(page.getByText("Budi Santoso").first()).toBeVisible();
  await page.getByRole("button", { name: "Hitung ulang" }).click();
  await expect(page.getByText("Sari Lestari").first()).toBeVisible();
  await page.getByRole("button", { name: "Posting", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button").last().click();
  await expect
    .poll(async () => (await tenant.call<{ state: string }>(`/payroll-runs/${run.id}`)).state)
    .toBe("done");
  const detail = await tenant.call<{ payslips: { id: string }[]; moveId: string | null }>(
    `/payroll-runs/${run.id}`,
  );
  expect(detail.payslips).toHaveLength(2);
  await page.goto(`/payroll/payslips/${detail.payslips[0]!.id}`);
  await expect(page.getByText(/Gaji pokok|Upah pokok/i).first()).toBeVisible();
});
