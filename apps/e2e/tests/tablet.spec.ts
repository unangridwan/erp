import { businessToday } from "./dates.js";
import { salesSetup } from "./fixtures.js";
import { expect, overflowX, signIn, test } from "./support.js";

test.use({ viewport: { width: 768, height: 1024 }, isMobile: true, hasTouch: true, colorScheme: "dark" });

/** Tablet: tabel baris yang tidak muat ditata bertingkat sehingga semua isian terlihat dan bisa disimpan. */
test("tablet: baris pesanan diisi tanpa geser ke samping", async ({ page, tenant, problems }) => {
  void problems;
  const s = await salesSetup(tenant);
  const order = await tenant.call<{ id: string }>("/sale-orders", "POST", {
    partnerId: s.customer,
    dateOrder: s.today,
    lines: [{ productId: s.product, quantity: "3" }],
  });

  await signIn(page, tenant);
  await page.goto(`/sales/orders/${order.id}`);
  const table = page.locator("table.lines");
  await expect(table).toHaveClass(/line-grid/);
  await page.getByRole("button", { name: "+ Tambah baris" }).tap();
  await table.getByLabel("Produk").nth(1).selectOption(s.product);
  await table.getByLabel("Kuantitas").nth(1).fill("2");
  const outside = await table.evaluate(
    (t) =>
      [...t.querySelectorAll("input, select, button")].filter((e) => {
        const r = e.getBoundingClientRect();
        return r.width > 0 && (r.left < 0 || r.right > window.innerWidth);
      }).length,
  );
  expect(outside).toBe(0);
  expect(await overflowX(page)).toBeLessThanOrEqual(0);

  await page.getByRole("button", { name: "Simpan", exact: true }).first().tap();
  await expect
    .poll(async () =>
      (await tenant.call<{ lines: { quantity: string }[] }>(`/sale-orders/${order.id}`)).lines.map((x) =>
        Number(x.quantity),
      ),
    )
    .toEqual([3, 2]);

  // Diputar ke layar lebar: kembali menjadi tabel biasa.
  await page.setViewportSize({ width: 1600, height: 1000 });
  await expect(table).not.toHaveClass(/line-grid/);
});

/** Tema gelap: teks di atas sorotan kuning Docs tetap gelap, bukan mengikuti warna teks tema. */
test("tema gelap: sorotan di Docs terbaca", async ({ page, tenant, problems }) => {
  void problems;
  const doc = await tenant.call<{ id: string }>("/docs/pages", "POST", { title: "Uji sorotan" });
  await tenant.call(`/docs/pages/${doc.id}`, "PATCH", {
    content: {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            { type: "text", text: "penting", marks: [{ type: "highlight", attrs: { color: "#fde68a" } }] },
          ],
        },
      ],
    },
  });
  await signIn(page, tenant);
  await page.goto(`/docs/${doc.id}`);
  await expect(page.locator(".doc-prose mark", { hasText: "penting" })).toHaveCSS("color", "rgb(27, 36, 48)");
});

/** Judul dashboard dan menu Lainnya tetap di dalam layar, di tablet maupun ponsel. */
test("tablet & ponsel: judul dashboard dan menu Lainnya tidak terpotong", async ({
  page,
  tenant,
  problems,
}) => {
  void problems;
  await signIn(page, tenant);
  for (const width of [768, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await page.goto("/bi/dashboards/sales");
    const title = page.locator("main h1");
    await expect(title).toBeVisible();
    const box = (await title.boundingBox())!;
    expect(box.width).toBeGreaterThan(80);
    expect(box.height).toBeLessThan(80);

    await page.goto("/accounts");
    await page.locator("details.more-menu > summary").tap();
    await expect(page.locator("details.more-menu .nav-items")).toBeVisible();
    expect(await overflowX(page)).toBeLessThanOrEqual(0);
  }
});

/** Daftar yang lebih lebar dari layar: tiap baris ditata bertingkat, semua kolom terlihat dan tetap bisa diurutkan. */
test("tablet: daftar lebar tampil tanpa digeser", async ({ page, tenant, problems }) => {
  void problems;
  for (const name of ["Calon pelanggan benih jagung", "Agen pupuk wilayah timur"])
    await tenant.call("/leads", "POST", {
      leadType: "lead",
      name,
      email: `${name.split(" ")[0]}@example.com`,
    });
  await signIn(page, tenant);
  await page.goto("/crm/leads");
  const table = page.locator("main table");
  const rows = table.locator("tbody tr");
  await expect(rows).toHaveCount(2);
  await expect(table).toHaveClass(/row-grid/);
  const wrap = page.locator("main .table-wrap");
  expect(await wrap.evaluate((w) => w.scrollWidth - w.clientWidth)).toBeLessThanOrEqual(0);
  expect(await overflowX(page)).toBeLessThanOrEqual(0);
  await table.getByRole("button", { name: "Nama" }).tap();
  await expect(rows.first()).toContainText("Agen pupuk");

  // Laptop: kembali menjadi tabel biasa.
  await page.setViewportSize({ width: 1600, height: 1000 });
  await expect(table).not.toHaveClass(/row-grid/);
});

/** Laptop: baris jurnal muat tanpa digeser, dan isian tidak saling menimpa. */
test("laptop: baris jurnal muat di layar", async ({ page, tenant, problems }) => {
  void problems;
  await tenant.call("/projects", "POST", { name: "Proyek Uji" });
  await page.setViewportSize({ width: 1366, height: 860 });
  await signIn(page, tenant);
  await page.goto("/accounting/moves/new");
  const table = page.locator("table.lines");
  await expect(table.getByLabel("Proyek").first()).toBeVisible();
  await expect
    .poll(() => table.evaluate((t) => t.scrollWidth - t.parentElement!.clientWidth))
    .toBeLessThanOrEqual(1);
  const overlaps = await table.evaluate((t) => {
    const boxes = [...t.querySelectorAll("tbody tr:first-child :is(input, select)")].map((e) =>
      e.getBoundingClientRect(),
    );
    return boxes.filter((a, i) =>
      boxes.some(
        (b, j) =>
          j > i &&
          a.left < b.right - 1 &&
          b.left < a.right - 1 &&
          a.top < b.bottom - 1 &&
          b.top < a.bottom - 1,
      ),
    ).length;
  });
  expect(overlaps).toBe(0);
});

/** Daftar tugas proyek: properti tugas turun ke baris kedua bila kolomnya tidak muat, dan tetap bisa diubah. */
test("tablet: daftar tugas proyek tanpa digeser", async ({ page, tenant, problems }) => {
  void problems;
  await page.setViewportSize({ width: 700, height: 1000 });
  const project = await tenant.call<{ id: string }>("/projects", "POST", { name: "Proyek Uji Tablet" });
  const task = await tenant.call<{ id: string }>("/project-tasks", "POST", {
    projectId: project.id,
    name: "Pasang rak gudang benih dan pupuk di cabang timur",
    dateDeadline: businessToday(),
    tags: ["lapangan", "klien prioritas", "gudang timur"],
  });
  await signIn(page, tenant);
  await page.goto(`/projects/${project.id}?tab=tasks`);
  const row = page.locator(".task-row", { hasText: "Pasang rak gudang" });
  await expect(row).toBeVisible();
  const wrap = page.locator(".task-list-wrap");
  await expect.poll(() => wrap.evaluate((w) => w.scrollWidth - w.clientWidth)).toBeLessThanOrEqual(0);
  expect(await overflowX(page)).toBeLessThanOrEqual(0);
  await row.getByLabel("Prioritas").selectOption("urgent");
  await expect
    .poll(async () => (await tenant.call<{ priority: string }>(`/project-tasks/${task.id}`)).priority)
    .toBe("urgent");
});

/** Dashboard BI: tabel yang tidak muat di kotaknya melebar satu baris penuh, tanpa mengubah tata letak tersimpan. */
test("tablet: tabel dashboard BI dan beban kerja tampil tanpa digeser", async ({
  page,
  tenant,
  problems,
}) => {
  void problems;
  const s = await salesSetup(tenant);
  const order = await tenant.call<{ id: string }>("/sale-orders", "POST", {
    partnerId: s.customer,
    dateOrder: s.today,
    lines: [{ productId: s.product, quantity: "2400000000" }],
  });
  await tenant.call(`/sale-orders/${order.id}/confirm`, "POST", {});
  const employee = await tenant.call<{ id: string }>("/employees", "POST", {
    employeeNo: "E-01",
    name: "Sari Dewi",
    joinDate: s.today,
  });
  const project = await tenant.call<{ id: string }>("/projects", "POST", { name: "Panen raya" });
  await tenant.call(`/projects/${project.id}/members`, "PUT", { members: [{ employeeId: employee.id }] });

  await signIn(page, tenant);
  await page.goto("/bi/dashboards/sales");
  const visual = page.locator(".bi-visual", { hasText: "Kontribusi pelanggan" });
  await expect(visual.locator("tfoot")).toContainText("100%");
  const slack = () => visual.locator(".bi-table").evaluate((w) => w.scrollWidth - w.clientWidth);
  await expect.poll(slack).toBeLessThanOrEqual(0);
  await expect.poll(async () => (await visual.boundingBox())!.width).toBeGreaterThan(600);
  // Layar lebar: kembali setengah baris seperti yang disusun.
  await page.setViewportSize({ width: 1600, height: 1000 });
  await expect
    .poll(async () => {
      const canvas = (await page.locator(".bi-canvas").boundingBox())!.width;
      return Math.round(((await visual.boundingBox())!.width / canvas) * 10);
    })
    .toBe(5);

  // Laptop: tabel yang sama juga tidak digeser, begitu pula setelah jendela diubah ukurannya.
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect.poll(slack).toBeLessThanOrEqual(0);

  await page.setViewportSize({ width: 768, height: 1024 });
  await page.goto("/projects/workload");
  const table = page.locator("table.workload");
  const wrap = page.locator(".table-scroll", { has: table });
  for (const weeks of ["12", "4"]) {
    await page.getByLabel("Rentang").selectOption(weeks);
    await expect(table.locator("tbody tr").first().locator("td")).toHaveCount(Number(weeks) + 1);
    await expect.poll(() => wrap.evaluate((w) => w.scrollWidth - w.clientWidth)).toBeLessThanOrEqual(0);
    if (weeks === "12") await expect(table).toHaveClass(/row-grid/);
    else await expect(table).not.toHaveClass(/row-grid/);
  }
});

/** Laptop: beban kerja 12 minggu dan pratinjau laporan tampil tanpa digeser. */
test("laptop: beban kerja panjang dan laporan baru tampil tanpa digeser", async ({
  page,
  tenant,
  problems,
}) => {
  void problems;
  await page.setViewportSize({ width: 1366, height: 768 });
  const employee = await tenant.call<{ id: string }>("/employees", "POST", {
    employeeNo: "E-01",
    name: "Sari Dewi",
    joinDate: businessToday(),
  });
  const project = await tenant.call<{ id: string }>("/projects", "POST", { name: "Panen raya" });
  await tenant.call(`/projects/${project.id}/members`, "PUT", { members: [{ employeeId: employee.id }] });
  await signIn(page, tenant);

  await page.goto("/projects/workload");
  await page.getByLabel("Rentang").selectOption("12");
  const table = page.locator("table.workload");
  await expect(table.locator("tbody tr").first().locator("td")).toHaveCount(13);
  await expect(table).toHaveClass(/row-grid/);
  expect(await overflowX(page)).toBeLessThanOrEqual(0);

  await page.goto("/bi/reports/new");
  const preview = page.locator("table.report-table");
  await expect(preview.locator("thead th")).toHaveCount(8);
  const wrap = page.locator(".table-wrap", { has: preview });
  await expect.poll(() => wrap.evaluate((w) => w.scrollWidth - w.clientWidth)).toBeLessThanOrEqual(0);
  await page.getByRole("button", { name: "Tampilkan semua kolom" }).click();
  expect(await preview.locator("thead th").count()).toBeGreaterThan(8);
});
