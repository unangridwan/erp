import { businessToday } from "./dates.js";
import { expect, overflowX, signIn, test } from "./support.js";

const iso = (days: number) => businessToday(new Date(Date.now() + days * 864e5));

/**
 * Produktivitas proyek: Tugas Saya (kelompok tenggat, tambah cepat, centang selesai) → timer dari tugas → widget
 * bilah atas → hentikan → timesheet draf. Lalu ikuti tugas, atur pengulangan, buat otomasi, dan proyek dari template.
 */
test("proyek: tugas saya, timer → timesheet, otomasi & template", async ({ page, tenant, problems }) => {
  void problems;
  const me = await tenant.call<{ userId: string }>("/auth/me");
  const emp = await tenant.call<{ id: string }>("/employees", "POST", {
    name: "Admin Uji",
    userId: me.userId,
    joinDate: iso(-400),
  });
  const project = await tenant.call<{ id: string; code: string }>("/projects", "POST", {
    name: "Kampanye E2E",
    state: "active",
  });
  await tenant.call(`/projects/${project.id}/members`, "PUT", { members: [{ employeeId: emp.id }] });
  await tenant.call("/project-tasks", "POST", {
    projectId: project.id,
    name: "Laporan mingguan",
    assigneeIds: [emp.id],
    dateDeadline: iso(-1),
  });
  await tenant.call("/project-tasks", "POST", {
    projectId: project.id,
    name: "Desain banner",
    assigneeIds: [emp.id],
    dateDeadline: iso(0),
  });

  await signIn(page, tenant);
  await page.goto("/me/tasks");
  await expect(page.getByRole("heading", { name: "Tugas Saya" })).toBeVisible();
  await expect(page.locator(".bucket-overdue", { hasText: "Laporan mingguan" })).toBeVisible();
  await expect(page.locator(".bucket-today", { hasText: "Desain banner" })).toBeVisible();

  // Tambah cepat → langsung ditugaskan ke saya (tanpa tanggal).
  await page.getByLabel("Tugas baru").fill("Telepon vendor");
  await page.getByRole("button", { name: "Tambah", exact: true }).click();
  await expect(page.locator(".bucket-none", { hasText: "Telepon vendor" })).toBeVisible();

  // Centang selesai → hilang dari daftar terbuka.
  await page.getByLabel("Selesai: Laporan mingguan").click();
  await expect(page.locator(".my-task-list li", { hasText: "Laporan mingguan" })).toHaveCount(0);

  // Kalender: seret tugas tanpa tanggal ke hari ini → bertenggat; ubah lewat daftar hari; pilihan tampilan diingat.
  await page.getByRole("button", { name: "Kalender" }).click();
  const cal = page.locator(".calendar-view");
  const todayCell = cal.locator(".cal-day.today");
  await expect(todayCell.locator(".cal-chip", { hasText: "Desain banner" })).toBeVisible();
  await cal.locator(".cal-side .cal-chip", { hasText: "Telepon vendor" }).dragTo(todayCell);
  await expect(todayCell.locator(".cal-chip", { hasText: "Telepon vendor" })).toBeVisible();
  await todayCell.locator(".cal-num").click();
  const dueInput = cal.getByLabel("Tenggat Telepon vendor");
  await dueInput.fill(iso(1));
  await dueInput.press("Enter");
  await expect(todayCell.locator(".cal-chip", { hasText: "Telepon vendor" })).toHaveCount(0);
  await page.goto("/me/tasks");
  await expect(cal).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await overflowX(page)).toBeLessThanOrEqual(0);
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.getByRole("button", { name: "Daftar", exact: true }).click();

  // Timer dari Tugas Saya → widget bilah atas → hentikan → timesheet draf.
  await page.locator(".my-task-list li", { hasText: "Desain banner" }).getByTitle("Mulai timer").click();
  const widget = page.locator(".top-timer");
  await expect(widget).toContainText("Desain banner");
  await expect(widget.locator(".top-timer-clock")).toHaveText(/00:00:0\d/);
  await widget.getByRole("button", { name: "Hentikan timer" }).click();
  const dialog = page.getByRole("dialog", { name: "Hentikan timer" });
  await dialog.getByLabel("Jam").fill("1,5");
  await dialog.getByRole("button", { name: "Simpan ke timesheet" }).click();
  await expect(widget).toHaveCount(0);
  const sheets = await tenant.call<{ hours: string; state: string; description: string }[]>(
    `/timesheets?projectId=${project.id}`,
  );
  expect(sheets).toEqual([expect.objectContaining({ hours: "1.50", state: "draft" })]);

  // Detail tugas: ikuti/berhenti & pengulangan mingguan.
  await page.goto(`/projects/${project.id}?tab=tasks`);
  await page
    .locator("tr.task-row", { hasText: "Desain banner" })
    .getByRole("button", { name: "Desain banner" })
    .click();
  const detail = page.locator(".task-detail");
  await expect(detail.getByRole("button", { name: /Mengikuti/ })).toBeVisible(); // penanggung jawab otomatis ikut
  await detail.getByRole("button", { name: /Mengikuti/ }).click();
  await expect(detail.getByRole("button", { name: /Ikuti/ })).toBeVisible();
  await detail.getByRole("button", { name: "Tidak berulang" }).click();
  await detail.getByLabel("Ulangi").selectOption("weekly");
  await detail.getByRole("button", { name: "Sen" }).click();
  await detail.getByRole("button", { name: "Simpan" }).click();
  await expect(detail.getByRole("button", { name: /Mingguan \(Sen\)/ })).toBeVisible();

  // Otomasi: ketika status berubah → prioritas Mendesak.
  await page.goto(`/projects/${project.id}?tab=automations`);
  await page.getByRole("button", { name: "+ Otomasi baru" }).click();
  await page.getByLabel("Nama aturan").fill("Status berubah → mendesak");
  await page.getByLabel("Aksi").selectOption("set_priority");
  await page.getByRole("button", { name: "Simpan" }).click();
  await expect(page.locator(".automation-list li", { hasText: "Status berubah → mendesak" })).toBeVisible();

  // Template bawaan → proyek baru dengan tugas bertanggal.
  await page.goto("/projects");
  await page.getByRole("button", { name: "Dari template" }).click();
  const tpl = page.getByRole("dialog", { name: "Buat proyek dari template" });
  await tpl.getByRole("button", { name: /Kampanye Marketing/ }).click();
  await tpl.getByLabel("Nama proyek *").fill("Kampanye Lebaran");
  await tpl.getByRole("button", { name: "Buat proyek" }).click();
  await expect(page.getByRole("heading", { name: /Kampanye Lebaran/ })).toBeVisible();
  await expect(page.locator("tr.task-row", { hasText: "Brief kampanye & target" })).toBeVisible();

  // Ponsel: Tugas Saya tidak meluap.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/me/tasks");
  await expect(page.locator(".my-task-list").first()).toBeVisible();
  expect(await overflowX(page)).toBeLessThanOrEqual(0);
});
