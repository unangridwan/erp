-- Perbaikan audit bug: selisih kurs ikut dibatalkan, PPN kasir disimpan di struk, penyusutan yang dibalik dilepas.

-- Jurnal selisih kurs otomatis (dibuat saat pelunasan valas) dan nilai valas tiap pemasangan, agar pembatalan
-- pelunasan mengembalikan sisa valas yang tepat dan ikut membalik selisih kursnya.
alter table account_moves add column is_exchange_difference boolean not null default false;
alter table partial_reconciles add column amount_currency numeric(20, 2);

-- Entri terposting dilindungi trigger; hanya penandanya yang diisi di sini.
alter table account_moves disable trigger user;
update account_moves m set is_exchange_difference = true
where m.ref = 'Selisih kurs' and m.move_type = 'entry' and m.state = 'posted' and m.reversed_entry_id is null
  and (select count(*) from account_move_lines l where l.move_id = m.id) = 2
  and not exists (select 1 from account_move_lines l where l.move_id = m.id and l.name is distinct from 'Selisih kurs')
  and exists (
    select 1 from account_move_lines l
    where l.move_id = m.id and l.amount_currency = 0 and l.debit + l.credit <> 0
      and exists (select 1 from partial_reconciles p where p.debit_line_id = l.id or p.credit_line_id = l.id)
  );
alter table account_moves enable trigger user;

update partial_reconciles p set amount_currency = 0
from account_move_lines l join account_moves m on m.id = l.move_id
where m.is_exchange_difference and (p.debit_line_id = l.id or p.credit_line_id = l.id);

-- Kasir: cara hitung harga & rincian PPN disimpan di struk; penutupan sesi tidak lagi menghitung ulang dari setelan
-- yang mungkin sudah berubah. Kosong = struk lama (dihitung dari setelan kasir).
alter table pos_orders
  add column prices_include_tax boolean,
  add column taxes jsonb;

-- Penyusutan yang jurnalnya sudah dibalik kembali terbuka di jadwal asetnya.
update asset_depreciation_lines d set move_id = null
from assets a
where a.id = d.asset_id and a.state in ('running', 'closed') and d.move_id is not null
  and exists (select 1 from account_moves r where r.reversed_entry_id = d.move_id);
update assets a set state = 'running'
where a.state = 'closed'
  and exists (select 1 from asset_depreciation_lines d where d.asset_id = a.id and d.move_id is null and d.amount <> 0);

-- Nilai dokumen (pesanan) dalam mata uang perusahaan memakai kurs tanggal dokumen; dipakai laporan & BI. Kurs belum ada
-- pada/sebelum tanggal itu: kurs paling awal sesudahnya, lalu 1. Kurs = IDR per 1 unit; IDR selalu 1.
create function fx_rate_on(currency text, on_date date) returns numeric
language sql stable as $$
  select case when currency = 'IDR' then 1 else coalesce(
    (select r.rate from currency_rates r where r.currency_code = currency and r.rate_date <= on_date
      order by r.rate_date desc limit 1),
    (select r.rate from currency_rates r where r.currency_code = currency order by r.rate_date limit 1),
    1) end
$$;
create function company_rate(currency text, company uuid, on_date date) returns numeric
language sql stable as $$
  select case when c.currency_code = currency then 1
    else fx_rate_on(currency, on_date) / fx_rate_on(c.currency_code, on_date) end
  from companies c where c.id = company
$$;
grant execute on function fx_rate_on(text, date), company_rate(text, uuid, date) to app_user;
