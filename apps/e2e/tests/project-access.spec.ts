import { businessToday } from "./dates.js";
import { API, expect, overflowX, signIn, test } from "./support.js";

const iso = (days: number) => businessToday(new Date(Date.now() + days * 864e5));

/**
 * Ruang & akses: buat ruang privat dan proyek di dalamnya → tidak terlihat pengguna lain sampai diberi akses → tamu
 * portal melihat hanya tugas yang dibagikan dan bisa bercakap → beban kerja dan pengalihan tugas.
 */
test("proyek: ruang privat, akses, tamu portal & beban kerja", async ({
  page,
  browser,
  tenant,
  problems,
}) => {
  test.slow();
  void problems;
  const me = await tenant.call<{ activeCompanyId: string }>("/auth/me");
  const role = await tenant.call<{ id: string }>("/roles", "POST", {
    code: "pm",
    name: "PM",
    permissions: ["project.write"],
  });
  const budi = await tenant.call<{ id: string }>("/users", "POST", {
    name: "Budi Santoso",
    email: "budi@example.com",
    password: "Rahasia-E2E-2026",
    roleIds: [role.id],
    companyIds: [me.activeCompanyId],
  });
  const emp: Record<string, string> = {};
  for (const [name, userId] of [
    ["Budi Santoso", budi.id],
    ["Sari Dewi", undefined],
  ] as const)
    emp[name] = (
      await tenant.call<{ id: string }>("/employees", "POST", { name, userId, joinDate: iso(-400) })
    ).id;
  const customer = await tenant.call<{ id: string }>("/partners", "POST", {
    name: "PT Klien Jaya",
    email: "klien@example.com",
    isCustomer: true,
  });

  // Ruang privat baru dari daftar proyek, lalu folder dan proyek di dalamnya.
  await signIn(page, tenant);
  await page.goto("/projects");
  await page.getByRole("button", { name: "Ruang baru" }).click();
  const dialog = page.getByRole("dialog", { name: "Ruang baru" });
  await dialog.getByLabel("Nama ruang *").fill("Direksi");
  await dialog.getByLabel(/Privat/).check();
  await dialog.getByRole("button", { name: "Buat ruang" }).click();
  await expect(page.getByRole("heading", { name: /Direksi/ })).toBeVisible();
  await page.getByLabel("Nama folder baru").fill("Strategi");
  await page.getByRole("button", { name: "Tambah folder" }).click();
  await expect(page.getByRole("heading", { name: /Strategi/ })).toBeVisible();
  await page.getByRole("link", { name: "Proyek baru" }).click();
  await page.getByLabel("Nama proyek *").fill("Ekspansi Rahasia");
  await expect(
    page.getByRole("combobox", { name: "Ruang", exact: true }).locator("option:checked"),
  ).toContainText("Direksi");
  await page.getByRole("combobox", { name: "Folder", exact: true }).selectOption({ label: "Strategi" });
  await page.getByRole("button", { name: "Buat proyek" }).click();
  await expect(page.getByRole("heading", { name: /Ekspansi Rahasia/ })).toBeVisible();
  await expect(page).toHaveURL(/\/projects\/[0-9a-f-]{36}/);
  const projectId = /projects\/([0-9a-f-]{36})/.exec(page.url())![1]!;
  const tree = page.locator(".project-tree");
  await expect(tree.getByRole("link", { name: "Ekspansi Rahasia" })).toBeVisible();

  // Favorit muncul di panel menu.
  await page.getByRole("button", { name: "Jadikan proyek favorit" }).click();
  await expect(tree.getByText("Proyek favorit")).toBeVisible();

  // Pengguna lain tidak melihat ruang maupun proyeknya.
  const login = await fetch(`${API}/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      tenantSlug: tenant.slug,
      email: "budi@example.com",
      password: "Rahasia-E2E-2026",
    }),
  });
  const session = (await login.json()) as { token: string; refreshToken: string };
  const ctx = await browser.newContext();
  const other = await ctx.newPage();
  await signIn(other, session);
  await other.goto("/projects");
  await expect(other.locator(".project-tree").getByRole("link", { name: "Umum" })).toBeVisible();
  await expect(other.getByText("Ekspansi Rahasia")).toHaveCount(0);
  await expect(other.getByText("Direksi")).toHaveCount(0);
  await other.goto(`/projects/${projectId}`);
  await expect(other.getByText("Proyek tidak ditemukan")).toBeVisible();

  // Beri akses lihat lewat tab Akses → proyek terbuka tanpa tombol ubah, ruangnya tetap tersembunyi.
  await page.getByRole("tab", { name: "Akses" }).click();
  await page.getByLabel("Tambah orang").fill("budi");
  await page.getByRole("button", { name: /Budi Santoso/ }).click();
  await page.getByLabel("Peran Budi Santoso").selectOption("viewer");
  await page.getByRole("button", { name: "Simpan akses" }).click();
  await expect(page.getByText("Akses disimpan")).toBeVisible();
  await other.reload();
  await expect(other.getByRole("heading", { name: /Ekspansi Rahasia/ })).toBeVisible();
  await expect(other.locator(".project-tree").getByText("Dibagikan ke saya")).toBeVisible();
  await expect(other.getByText("Direksi")).toHaveCount(0);

  // Tamu portal: tambah kontak pelanggan, bagikan satu tugas dari detailnya.
  await page.getByLabel("Tambah tamu (kontak pelanggan)").selectOption({ label: "PT Klien Jaya" });
  await page.getByRole("button", { name: "Tambah tamu" }).click();
  await expect(page.locator(".people-role-list li", { hasText: "PT Klien Jaya" })).toContainText(
    "Belum diundang",
  );
  const task = await tenant.call<{ id: string }>("/project-tasks", "POST", {
    projectId,
    name: "Uji terima",
    estimateHours: 60,
    dateDeadline: iso(2),
  });
  await tenant.call("/project-tasks", "POST", { projectId, name: "Hitung margin" });
  await page.goto(`/projects/tasks/${task.id}`);
  const thread = page.locator(".guest-thread");
  await thread.getByLabel("Tampilkan ke tamu").click();
  await expect(thread.getByLabel(/Balas pelanggan/)).toBeVisible();

  const invite = await tenant.call<{ inviteUrl: string }>(
    `/partners/${customer.id}/portal-invite`,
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
  const guest = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
  await guest.goto("/portal/login");
  await guest.evaluate((t) => localStorage.setItem("erp.portal", t), portal.token);
  await guest.goto("/portal");
  await guest.getByRole("link", { name: /Ekspansi Rahasia/ }).click();
  await expect(guest.getByRole("link", { name: "Uji terima" })).toBeVisible();
  await expect(guest.getByText("Hitung margin")).toHaveCount(0);
  expect(await overflowX(guest)).toBeLessThanOrEqual(0);
  await guest.getByRole("link", { name: "Uji terima" }).click();
  await guest.getByLabel("Tulis pesan").fill("Kapan mulai uji?");
  await guest.getByRole("button", { name: "Kirim" }).click();
  await expect(guest.locator(".ticket-message", { hasText: "Kapan mulai uji?" })).toBeVisible();
  await page.reload();
  await thread.getByLabel(/Balas pelanggan/).fill("Senin depan, Pak/Bu.");
  await thread.getByRole("button", { name: "Kirim ke pelanggan" }).click();
  await expect(thread.locator(".ticket-message")).toHaveCount(2);
  await guest.reload();
  await expect(guest.getByText("Senin depan, Pak/Bu.")).toBeVisible();

  // Beban kerja: tugaskan lewat pilihan (alternatif seret) → beban orangnya berlebih.
  await tenant.call(`/projects/${projectId}/members`, "PUT", { members: [{ employeeId: emp["Sari Dewi"] }] });
  await page.goto("/projects/workload");
  await page.getByLabel("Tugaskan Uji terima ke").or(page.getByLabel("Alihkan Uji terima ke")).selectOption({
    label: "Sari Dewi",
  });
  const row = page.locator("table.workload tbody tr", { hasText: "Sari Dewi" });
  await expect(row.locator(".load-over").first()).toBeVisible();
  await row.locator(".load-over").first().click();
  await expect(page.getByRole("dialog").getByRole("link", { name: "Uji terima" })).toBeVisible();

  for (const url of ["/projects/workload", `/projects/${projectId}?tab=access`]) {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(url);
    await expect(page.locator(".workload, .access-panel").first()).toBeVisible();
    expect(await overflowX(page), url).toBeLessThanOrEqual(0);
  }
});
