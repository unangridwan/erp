import { businessToday } from "./dates.js";
import { expect, overflowX, signIn, test } from "./support.js";

const iso = (days: number) => businessToday(new Date(Date.now() + days * 864e5));

/**
 * Proyek kelas ClickUp: tambah tugas di List → ubah sel → pindah kolom di Board → Kalender & Gantt tampil →
 * panel detail (checklist) → simpan view → pengaturan status. Diakhiri pemeriksaan ponsel.
 */
test("proyek: tugas di list, board, kalender, gantt & detail", async ({ page, tenant, problems }) => {
  void problems;
  const emp = await tenant.call<{ id: string }>("/employees", "POST", {
    name: "Budi Santoso",
    joinDate: iso(-400),
  });
  const project = await tenant.call<{ id: string }>("/projects", "POST", { name: "Implementasi Klien E2E" });
  await tenant.call(`/projects/${project.id}/members`, "PUT", { members: [{ employeeId: emp.id }] });
  const board = await tenant.call<{ stages: { id: string; name: string; isDone: boolean }[] }>(
    `/projects/${project.id}/tasks`,
  );
  const [todo, doing] = board.stages;
  await tenant.call("/project-tasks", "POST", {
    projectId: project.id,
    name: "Kickoff klien",
    stageId: todo!.id,
    dateStart: iso(-2),
    dateDeadline: iso(3),
  });

  await signIn(page, tenant);
  await page.goto(`/projects/${project.id}?tab=tasks`);

  // List: tambah cepat lalu ubah prioritas langsung di sel.
  await page.getByRole("button", { name: "+ Tambah tugas" }).first().click();
  await page.getByLabel("Nama tugas baru").fill("Migrasi saldo awal");
  await page.getByLabel("Nama tugas baru").press("Enter");
  const row = page.locator("tr.task-row", { hasText: "Migrasi saldo awal" });
  await expect(row).toBeVisible();
  await row.getByLabel("Prioritas").selectOption("urgent");
  await expect
    .poll(async () => {
      const b = await tenant.call<{ tasks: { name: string; priority: string }[] }>(
        `/projects/${project.id}/tasks`,
      );
      return b.tasks.find((t) => t.name === "Migrasi saldo awal")?.priority;
    })
    .toBe("urgent");

  // Board: seret kartu ke kolom berikutnya.
  await page.getByRole("button", { name: /Papan/ }).click();
  const card = page.locator(".task-card", { hasText: "Migrasi saldo awal" });
  await card.dragTo(page.getByRole("region", { name: doing!.name }));
  await expect
    .poll(async () => {
      const b = await tenant.call<{ tasks: { name: string; stageId: string }[] }>(
        `/projects/${project.id}/tasks`,
      );
      return b.tasks.find((t) => t.name === "Migrasi saldo awal")?.stageId;
    })
    .toBe(doing!.id);

  // Kalender & Gantt menampilkan tugas bertanggal.
  await page.getByRole("button", { name: /Kalender/ }).click();
  await expect(page.locator(".cal-chip", { hasText: "Kickoff klien" }).first()).toBeVisible();
  await expect(page.locator(".cal-side", { hasText: "Migrasi saldo awal" })).toBeVisible();
  await page.getByRole("button", { name: /Gantt/ }).click();
  await expect(page.locator(".gantt-bar", { hasText: "Kickoff klien" })).toBeVisible();

  // Panel detail: checklist.
  await page.locator(".gantt-row", { hasText: "Kickoff klien" }).getByRole("button").first().click();
  const detail = page.locator(".task-detail");
  await expect(detail.getByLabel("Nama tugas")).toHaveValue("Kickoff klien");
  await detail.getByLabel("Butir checklist baru").fill("Kirim agenda rapat");
  await detail.getByLabel("Butir checklist baru").press("Enter");
  await expect(detail.locator(".checklist li", { hasText: "Kirim agenda rapat" })).toBeVisible();
  // Deskripsi memakai editor Docs (format & perintah "/"), tersimpan saat keluar dari editor.
  const desc = detail.locator(".ProseMirror");
  await desc.click();
  await page.keyboard.type("/checklist");
  await page.locator(".doc-suggest button.active").waitFor();
  await page.keyboard.press("Enter");
  await page.keyboard.type("Siapkan akses sistem");
  await detail.getByLabel("Butir checklist baru").click();
  await expect
    .poll(async () => {
      const b = await tenant.call<{ tasks: { id: string; name: string }[] }>(`/projects/${project.id}/tasks`);
      const id = b.tasks.find((t) => t.name === "Kickoff klien")!.id;
      return (await tenant.call<{ description: string | null }>(`/project-tasks/${id}`)).description;
    })
    .toContain("Siapkan akses sistem");
  await page.keyboard.press("Escape");

  // Simpan view baru (Board tersimpan).
  await page.getByRole("button", { name: "＋ View" }).click();
  await page.getByLabel("Nama view").fill("Papan tim");
  await page.getByLabel("Jenis").selectOption("board");
  await page.getByRole("button", { name: "Buat view" }).click();
  await expect(page.locator(".saved-view.active", { hasText: "Papan tim" })).toBeVisible();
  await expect(page.locator(".task-card", { hasText: "Kickoff klien" })).toBeVisible();

  // Pengaturan: tambah status khusus proyek.
  await page.getByRole("tab", { name: "Pengaturan tugas" }).click();
  await page.getByRole("button", { name: "＋ Status" }).click();
  await page.getByLabel("Nama status").last().fill("Menunggu klien");
  await page.getByRole("button", { name: "Simpan status" }).click();
  await expect
    .poll(async () =>
      (await tenant.call<{ stages: { name: string }[] }>(`/projects/${project.id}/tasks`)).stages.map(
        (s) => s.name,
      ),
    )
    .toContain("Menunggu klien");

  // Ponsel: tidak meluap.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/projects/${project.id}?tab=tasks&view=board`);
  await expect(page.locator(".task-card").first()).toBeVisible();
  expect(await overflowX(page)).toBeLessThanOrEqual(1);
});
