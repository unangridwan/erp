-- C5: kalender perusahaan, ucapan ulang tahun & masa kerja.

create table company_events (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null default nullif(current_setting('app.tenant_id', true), '')::uuid references tenants(id) on delete cascade,
  company_id uuid not null,
  title text not null check (char_length(title) between 1 and 200),
  kind text not null default 'event' check (kind in ('event', 'meeting', 'deadline', 'training', 'other')),
  date_from date not null,
  date_to date not null,
  all_day boolean not null default true,
  time_from time,
  time_to time,
  location text,
  description text,
  department_id uuid,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, id),
  foreign key (tenant_id, company_id) references companies (tenant_id, id),
  foreign key (tenant_id, department_id) references departments (tenant_id, id) on delete set null,
  check (date_to >= date_from)
);
create index company_events_range_idx on company_events (company_id, date_from, date_to);

-- De-dup ucapan harian (sekali per perusahaan per hari).
create table hr_celebration_log (
  tenant_id uuid not null default nullif(current_setting('app.tenant_id', true), '')::uuid references tenants(id) on delete cascade,
  company_id uuid not null,
  sent_on date not null,
  primary key (tenant_id, company_id, sent_on)
);

do $$
declare t text;
begin
  foreach t in array array['company_events', 'hr_celebration_log'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format(
      'create policy tenant_isolation on %I using (tenant_id = nullif(current_setting(''app.tenant_id'', true), '''')::uuid) with check (tenant_id = nullif(current_setting(''app.tenant_id'', true), '''')::uuid)',
      t);
    execute format('grant select, insert, update, delete on %I to app_user', t);
  end loop;
end $$;

-- Ulang tahun (tanggal & bulan saja) & masa kerja tampil di kalender karyawan; ucapan otomatis pada hari H.
alter table payroll_settings
  add column celebrations_visible boolean not null default true,
  add column celebration_notify boolean not null default true;
