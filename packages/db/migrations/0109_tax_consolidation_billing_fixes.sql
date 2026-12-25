-- Perbaikan audit bug pajak, konsolidasi & billing.

-- Jurnal tutup sesi kasir (dan pembaliknya) lama: tandai baris PPN agar ikut laporan PPN.
alter table account_move_lines disable trigger user;
update account_move_lines l set tax_line_id = t.id
from pos_sessions s, account_moves m, taxes t
where s.move_id is not null and (m.id = s.move_id or m.reversed_entry_id = s.move_id)
  and l.move_id = m.id and l.tax_line_id is null and l.tenant_id = s.tenant_id
  and t.tenant_id = s.tenant_id and t.company_id = s.company_id and t.account_id = l.account_id
  and l.name = t.name || ' kasir ' || s.name;
alter table account_move_lines enable trigger user;

-- Satu nota retur aktif per nota debit. Duplikat yang belum dilaporkan dibatalkan; yang sudah disetujui dipertahankan.
update tax_returns r set state = 'cancelled', updated_at = now()
from (
  select id, row_number() over (
    partition by move_id
    order by case state when 'approved' then 0 when 'exported' then 1 else 2 end, created_at, id) as rn
  from tax_returns where state <> 'cancelled'
) d
where d.id = r.id and d.rn > 1;
create unique index tax_returns_move_uq on tax_returns (move_id) where state <> 'cancelled';

-- Faktur pengganti yang sudah terbit lalu dibatalkan: faktur yang diganti ikut batal agar penjualannya bisa
-- dibuatkan faktur pajak baru (diulang untuk rantai pengganti).
do $$
declare n int;
begin
  loop
    update tax_invoices o set state = 'cancelled', updated_at = now()
    where o.state = 'replaced'
      and exists (select 1 from tax_invoices r where r.replaces_id = o.id)
      and not exists (select 1 from tax_invoices r where r.replaces_id = o.id and r.state <> 'cancelled');
    get diagnostics n = row_count;
    exit when n = 0;
  end loop;
end $$;

-- Kurs penutupan & rata-rata yang diisi manual dibedakan dari Kurs Harian, agar Hitung ulang memakai kurs terbaru.
-- Konsolidasi lama tidak mencatat asalnya: kursnya dianggap manual (kosongkan isian kurs untuk kembali ke Kurs Harian).
alter table consolidation_entities
  add column closing_rate_manual boolean not null default false,
  add column average_rate_manual boolean not null default false;
update consolidation_entities e set closing_rate_manual = true, average_rate_manual = true
from consolidation_runs r where r.id = e.run_id and e.currency_code <> r.currency_code;
