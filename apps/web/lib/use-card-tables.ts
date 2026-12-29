"use client";

import { useEffect } from "react";

/**
 * Tabel yang bukan daftar data (matriks, laporan) tetap tabel di ponsel. Baris dokumen (`lines`) ikut menjadi kartu;
 * baris yang bisa diisi ditata sebagai form kecil oleh CSS.
 */
const SKIP = ["mpp-lines", "perm-table", "budget-grid", "attendance-matrix", "no-cards"];

const headerText = (th: Element) =>
  (th.getAttribute("aria-label") ?? th.textContent ?? "").replace(/[↑↓↕▲▼⇅]/g, "").trim();

/** Isian di sel tabel tanpa label sendiri dinamai menurut judul kolomnya (pembaca layar). */
function nameControls(table: HTMLTableElement) {
  const head = table.tHead?.rows[table.tHead.rows.length - 1];
  if (!head) return;
  const controls = table.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(
    "tbody :is(select, input, textarea):not([aria-label]):not([aria-labelledby])",
  );
  for (const control of controls) {
    if (control.labels?.length) continue;
    const cell = control.closest("td");
    const name = cell && head.cells[cell.cellIndex] ? headerText(head.cells[cell.cellIndex]!) : "";
    if (name) control.setAttribute("aria-label", name);
  }
}

/** Lebar layar tablet: di atas ini tabel baris dokumen selalu tetap tabel. */
const TABLET = "(min-width: 641px) and (max-width: 1180px)";

/** Tabel baris dokumen, dan tabel lain yang barisnya bisa diisi; `no-stack` untuk yang lebih enak dibaca sebagai tabel. */
const FORM_TABLES =
  'table.data-cards:not(.line-grid, .no-stack):is(.lines, :has(tbody :is(select, textarea, input:not([type="checkbox"]))))';

/** Di atas lebar ponsel tabel tetap tabel selama muat; yang tidak muat dirapatkan dulu. */
export const WIDE = "(min-width: 641px)";
const FITTABLE = "table.data-cards:not(.line-grid, .row-grid, .task-rows)";

/**
 * Tabel baca yang tetap tidak muat setelah dirapatkan: tiap baris ditata bertingkat dengan label. Tidak untuk
 * tabel dashboard BI: kotaknya dilebarkan oleh `components/bi/canvas.tsx`.
 */
const ROW_TABLES = "table:not(.no-stack, .bi-visual-body table)";

/** Laporan buatan pengguna bisa berisi puluhan kolom; di atas jumlah ini tetap tabel dengan kolom pertama diam. */
const MAX_ROW_COLUMNS = 12;
const rowsFit = (table: HTMLTableElement) =>
  !table.matches(".report-table") || (table.tHead?.rows[0]?.cells.length ?? 0) <= MAX_ROW_COLUMNS;

/** Isi sel sependek ini (tanggal, kode, status) tidak dipecah menjadi dua baris saat tabel dirapatkan. */
const SHORT = 14;

/** Wadah tabel yang bergulir ke samping. */
const WRAPS = ".table-wrap, .table-scroll, .kanban";

/**
 * Daftar sebagai kartu di layar sempit: setiap sel diberi `data-label` dari judul kolomnya dan tabel diberi kelas
 * `data-cards` (bukan `cards`: nama itu sudah dipakai grid kartu global sehingga tabel desktop ikut rusak); CSS
 * (`@media (max-width: 640px)`) menyusun tiap baris jadi kartu "Label: nilai". Berlaku otomatis untuk semua tabel
 * ≥ 3 kolom di halaman (termasuk tabel yang dibuat halaman sendiri) dan baris yang dimuat belakangan.
 */
export function useCardTables() {
  useEffect(() => {
    const el = document.body;
    let frame = 0;
    // Tabel lebih lebar dari wadahnya: beri petunjuk masih ada kolom di kanan, dan bisa digulir dengan papan ketik.
    const hint = (wrap: Element) => {
      const rest = wrap.scrollWidth - wrap.clientWidth;
      const scrolls = rest > 4 && getComputedStyle(wrap).overflowX !== "visible";
      wrap.classList.toggle("more-right", scrolls && wrap.scrollLeft < rest - 4);
      if (scrolls && !wrap.hasAttribute("tabindex")) wrap.setAttribute("tabindex", "0");
    };
    const hintAll = () => {
      for (const wrap of el.querySelectorAll(WRAPS)) hint(wrap);
    };
    const onScroll = (e: Event) => {
      if (e.target instanceof Element && e.target.matches(WRAPS)) hint(e.target);
    };
    // Tablet: tabel baris dokumen yang tidak muat ditata bertingkat (`line-grid`) agar isiannya tidak perlu digulir.
    // Setelah ditata, lebarnya tidak lagi menunjukkan apakah tabel muat; dinilai ulang hanya saat ukuran layar berubah.
    const stack = () => {
      if (!window.matchMedia(TABLET).matches) return;
      for (const table of el.querySelectorAll<HTMLTableElement>(FORM_TABLES)) {
        const wrap = table.closest(WRAPS) ?? table.parentElement!;
        if (table.scrollWidth > wrap.clientWidth + 4) table.classList.add("line-grid");
      }
    };
    // Tabel lain yang tidak muat: teks turun baris (`fit`); bila masih lebar, kolom nama diam saat digeser (`pin-*`).
    const fit = () => {
      if (!window.matchMedia(WIDE).matches) return;
      for (const table of el.querySelectorAll<HTMLTableElement>(FITTABLE)) {
        if (table.matches(".pin-1, .pin-2")) continue;
        const wrap = table.closest(WRAPS) ?? table.parentElement!;
        const tooWide = () => table.scrollWidth > wrap.clientWidth + 4;
        if (!tooWide()) continue;
        table.classList.add("fit");
        if (!tooWide()) continue;
        table.classList.add("dense");
        if (!tooWide()) continue;
        const tablet = window.matchMedia(TABLET).matches;
        // Laptop: huruf dan jarak lebih kecil masih nyaman dibaca; di tablet langsung ditata bertingkat.
        if (!tablet) {
          table.classList.add("snug");
          if (!tooWide()) continue;
        }
        const rows = table.matches(FORM_TABLES)
          ? "line-grid"
          : table.matches(ROW_TABLES) && rowsFit(table) && table.tBodies[0]?.rows.length
            ? "row-grid"
            : tablet && table.matches(".task-list.list")
              ? "task-rows"
              : null;
        if (rows) {
          table.classList.remove("fit", "dense", "snug");
          table.classList.add(rows);
          continue;
        }
        // Kolom centang di depan ikut bergeser; yang diam kolom sesudahnya.
        const first = table.tHead?.rows[table.tHead.rows.length - 1]?.cells[0];
        table.classList.add(first?.querySelector('input[type="checkbox"]') ? "pin-2" : "pin-1");
      }
    };
    const onResize = () => {
      for (const table of el.querySelectorAll("table:is(.line-grid, .row-grid, .task-rows, .fit)"))
        table.classList.remove(
          "line-grid",
          "row-grid",
          "task-rows",
          "fit",
          "dense",
          "snug",
          "pin-1",
          "pin-2",
        );
      schedule();
    };
    const label = () => {
      frame = 0;
      for (const table of el.querySelectorAll<HTMLTableElement>("table")) {
        nameControls(table);
        sizes.observe(table);
        if (SKIP.some((c) => table.classList.contains(c))) continue;
        const headRow = table.tHead?.rows[table.tHead.rows.length - 1];
        if (!headRow) continue;
        const headers: string[] = [];
        for (const th of headRow.cells) {
          // Judul kolom tanpa ikon urut (↕ ▲ ▼).
          const text = headerText(th);
          for (let i = 0; i < th.colSpan; i++) headers.push(text);
        }
        if (headers.length < 3) continue;
        if (!table.classList.contains("data-cards")) {
          table.classList.add("data-cards");
          // display:block di CSS kartu menghapus semantik tabel di sebagian browser; pertahankan lewat role ARIA.
          table.setAttribute("role", "table");
          for (const section of [table.tHead, ...table.tBodies]) section?.setAttribute("role", "rowgroup");
          headRow.setAttribute("role", "row");
          for (const th of headRow.cells) th.setAttribute("role", "columnheader");
        }
        // Baris total di kaki tabel juga diberi label: angkanya tidak lagi berada di bawah judul kolomnya.
        for (const body of [...table.tBodies, ...(table.tFoot ? [table.tFoot] : [])])
          for (const row of body.rows) {
            const key = headers.join("|");
            if (row.dataset.cardsLabeled === key) continue;
            row.dataset.cardsLabeled = key;
            row.setAttribute("role", "row");
            let col = 0;
            // Baris ringkasan (kaki tabel atau diawali sel gabungan): hanya angkanya yang berlabel, tanpa judul kartu.
            const first = row.cells[0];
            const summary = body === table.tFoot || (first?.colSpan ?? 1) > 1;
            const nums = [...row.cells].filter((c) => c.classList.contains("num"));
            // "Total … 210.000": satu teks dan satu angka cukup satu baris.
            row.toggleAttribute(
              "data-total",
              summary && nums.length === 1 && !!first?.textContent?.trim() && !first.querySelector("button"),
            );
            let titled = summary;
            for (const cell of row.cells) {
              const text = cell.colSpan > 1 || (summary && !nums.includes(cell)) ? "" : (headers[col] ?? "");
              cell.setAttribute("data-label", text);
              cell.classList.toggle("cell-short", (cell.textContent ?? "").trim().length <= SHORT);
              if (!cell.hasAttribute("role")) cell.setAttribute("role", "cell");
              cell.classList.toggle("card-title", !titled && !!text && cell.colSpan === 1);
              if (text && cell.colSpan === 1) titled = true;
              col += cell.colSpan;
            }
          }
      }
      stack();
      fit();
      hintAll();
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(label);
    };
    // Lebar tabel juga berubah tanpa perubahan isi, misalnya saat font selesai dimuat.
    const sizes = new ResizeObserver(schedule);
    schedule();
    const observer = new MutationObserver(schedule);
    observer.observe(el, { childList: true, subtree: true });
    document.addEventListener("scroll", onScroll, { capture: true, passive: true });
    window.addEventListener("resize", onResize);
    return () => {
      document.removeEventListener("scroll", onScroll, { capture: true });
      window.removeEventListener("resize", onResize);
      observer.disconnect();
      sizes.disconnect();
      if (frame) cancelAnimationFrame(frame);
    };
  }, []);
}
