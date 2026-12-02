import { sql, type Db } from "@erp/db";
import { createDb } from "@erp/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { LINK_LOOKUP_COLUMNS } from "../src/links/links.module.js";
import { hasDb } from "./helpers.js";

/** Kolom pencarian per dokumen di luar `byColumn` (relasi kustom & daftar yang sering disaring). */
const EXTRA_LOOKUPS = [
  ["account_moves", "partner_id"],
  ["account_move_lines", "partner_id"],
  ["account_move_lines", "product_id"],
  ["crm_leads", "partner_id"],
  ["crm_leads", "contact_id"],
  ["support_tickets", "partner_id"],
  ["support_tickets", "contact_id"],
  ["sale_order_lines", "product_id"],
  ["purchase_order_lines", "product_id"],
  ["stock_quants", "product_id"],
  ["stock_moves", "location_id"],
  ["stock_moves", "location_dest_id"],
  ["employees", "department_id"],
  ["employees", "user_id"],
  ["dms_documents", "res_id"],
] as const;

/**
 * Audit indeks: setiap kolom yang dipakai untuk mencari dokumen terkait harus punya indeks yang diawali kolom itu
 * (boleh didahului `tenant_id`/`company_id` atau `res_model`), agar panel "Dokumen terkait" tidak memindai tabel penuh.
 */
describe.skipIf(!hasDb)("Audit indeks kolom pencarian", () => {
  let db: Db;
  let close: () => Promise<void>;

  beforeAll(async () => {
    const h = createDb(process.env.DATABASE_URL!);
    db = h.db;
    close = () => h.client.end();
  });
  afterAll(() => close?.());

  it("semua kolom relasi /links & pencarian umum berindeks", async () => {
    const wanted = [
      ...new Map(
        [...LINK_LOOKUP_COLUMNS.map((c) => [c.table, c.column] as const), ...EXTRA_LOOKUPS].map((c) => [
          `${c[0]}.${c[1]}`,
          c,
        ]),
      ).values(),
    ];
    expect(wanted.length).toBeGreaterThan(20);
    const rows = await db.execute<{ tbl: string; cols: string[] }>(sql`
      select i.indrelid::regclass::text as tbl,
        array(select a.attname from unnest(i.indkey) with ordinality k(n, o)
          join pg_attribute a on a.attrelid = i.indrelid and a.attnum = k.n order by k.o) as cols
      from pg_index i join pg_class c on c.oid = i.indrelid
      where c.relnamespace = 'public'::regnamespace`);
    const prefixes = new Set(["tenant_id", "company_id", "res_model"]);
    const indexed = (table: string, column: string) =>
      [...rows].some((r) => {
        if (r.tbl !== table) return false;
        const lead = r.cols.findIndex((c) => !prefixes.has(c));
        return lead >= 0 && lead <= 2 && r.cols[lead] === column;
      });
    const missing = wanted.filter(([t, c]) => !indexed(t, c)).map(([t, c]) => `${t}.${c}`);
    expect(missing, "kolom pencarian tanpa indeks — tambahkan di migrasi").toEqual([]);
  });
});
