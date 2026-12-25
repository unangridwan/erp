-- Perbaikan audit bug otomasi & rekrutmen.

-- Jadwal aturan dihitung sejak aturan (kembali) aktif atau jadwalnya diubah, bukan sejak dibuat.
alter table automation_rules add column activated_at timestamptz not null default now();
update automation_rules set activated_at = created_at;

-- Lowongan yang ditutup otomatis karena kuota terpenuhi (boleh dibuka lagi saat penerimaan dibatalkan).
alter table job_openings add column auto_closed boolean not null default false;
update job_openings o set auto_closed = true
where o.state = 'closed' and o.date_close is not null
  and (select count(*) from applicants a where a.opening_id = o.id and a.stage = 'hired') >= o.quota;

-- Tanggal tutup mengikuti status, dari jalur mana pun lowongan ditutup/dibuka.
create function erp_job_opening_dates() returns trigger language plpgsql as $$
begin
  if new.state = 'open' then
    new.date_close := null;
    new.auto_closed := false;
  elsif new.date_close is null then
    new.date_close := case when tg_op = 'UPDATE' and old.state = 'closed'
      then coalesce(old.date_close, current_date) else current_date end;
  end if;
  return new;
end $$;
create trigger job_opening_dates before insert or update on job_openings
  for each row execute function erp_job_opening_dates();

-- Pelamar yang sudah ditolak tidak lagi punya penawaran aktif.
update job_offers o set state = 'cancel', updated_at = now()
from applicants a
where a.id = o.applicant_id and a.stage = 'refused' and o.state in ('draft', 'sent', 'accepted');

-- UU PDP: isi & nilai penawaran pelamar yang sudah dianonimkan ikut dihapus.
update job_offers o set body = '', wage = 0, benefits = null, response_note = null, updated_at = now()
from applicants a
where a.id = o.applicant_id and a.anonymized_at is not null;
