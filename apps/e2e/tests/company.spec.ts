import { businessToday } from "./dates.js";
import { API, expect, signIn, test, type Tenant } from "./support.js";

/** Panggil API atas nama perusahaan tertentu. */
async function callAs<T>(t: Tenant, companyId: string, path: string, method = "GET", body?: unknown) {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${t.token}`,
      "X-Company-Id": companyId,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`${method} ${path} ${res.status} ${await res.text()}`);
  return (await res.json()) as T;
}

/** Dokumen perusahaan lain dibuka dari tautan: pilihannya dari perusahaan itu, perusahaan aktif tidak berubah. */
test("dokumen perusahaan lain terbuka lengkap", async ({ page, tenant, problems }) => {
  void problems;
  const first = (await tenant.call<{ activeCompanyId: string }>("/auth/me")).activeCompanyId;
  const other = await tenant.call<{ id: string }>("/companies", "POST", { code: "DUA", name: "PT Uji Dua" });
  const as = <T>(path: string, method?: string, body?: unknown) =>
    callAs<T>(tenant, other.id, path, method, body);
  const journal = await as<{ id: string }>("/journals", "POST", {
    code: "UJI",
    name: "Uji",
    journalType: "general",
  });
  const account = (code: string, name: string, accountType: string) =>
    as<{ id: string }>("/accounts", "POST", { code, name, accountType });
  const cash = await account("9-1001", "Kas Khusus Dua", "asset_cash");
  const equity = await account("9-3001", "Modal Khusus Dua", "equity");
  const move = await as<{ id: string }>("/moves", "POST", {
    moveType: "entry",
    journalId: journal.id,
    date: businessToday(),
    lines: [
      { accountId: cash.id, debit: "1000", credit: "0" },
      { accountId: equity.id, debit: "0", credit: "1000" },
    ],
  });
  const lead = await as<{ id: string }>("/leads", "POST", { leadType: "lead", name: "Lead Perusahaan Dua" });

  await signIn(page, tenant);
  await page.goto(`/accounting/moves/${move.id}`);
  const banner = page.getByRole("status").filter({ hasText: "Data ini milik PT Uji Dua" });
  await expect(banner).toBeVisible();
  const selected = page.locator("table.lines tbody tr").first().locator("select").first();
  await expect(selected.locator("option:checked")).toHaveText(/Kas Khusus Dua/);

  // Data yang hanya bisa dibuka dari perusahaannya sendiri dicari di perusahaan lain milik pengguna.
  await page.goto(`/crm/leads/${lead.id}`);
  await expect(page.getByRole("heading", { name: /Lead Perusahaan Dua/ })).toBeVisible();
  await expect(banner).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem("erp.company"))).toBe(first);

  // Halaman lain kembali memakai perusahaan aktif; tombol di keterangan memindahkan perusahaan aktif.
  await page.goto("/crm/leads");
  await expect(page.locator("main .table-wrap")).toBeVisible();
  await expect(banner).toHaveCount(0);
  await page.goto(`/crm/leads/${lead.id}`);
  await page.getByRole("button", { name: "Beralih ke PT Uji Dua" }).click();
  await expect(banner).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => localStorage.getItem("erp.company"))).toBe(other.id);

  // Data yang memang tidak ada tetap dilaporkan tidak ditemukan.
  await page.goto("/crm/leads/00000000-0000-4000-8000-000000000000");
  await expect(page.getByText(/tidak ditemukan/i).first()).toBeVisible();
});
