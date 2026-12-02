-- Kontrak & surat: jenis karyawan, template surat (pengangkatan, SK mutasi, keterangan kerja), mutasi antar perusahaan
-- grup, riwayat perubahan nomor karyawan (NPP).

-- Jenis karyawan (status kepegawaian), terpisah dari jenis kontrak.
alter table employees
  add column employment_type text check (
    employment_type in ('permanent', 'contract', 'probation', 'daily', 'intern', 'outsourced', 'partner')
  ),
  -- Karyawan hasil mutasi antar perusahaan grup: rekaman asal di perusahaan lain.
  add column transferred_from_id uuid;

-- Isi awal dari kontrak berjalan: jenis kontrak waktu tertentu = kontrak, selain itu tetap.
update employees e
set employment_type = case when t.fixed_term then 'contract' else 'permanent' end
from contracts c
join contract_types t on t.tenant_id = c.tenant_id and t.code = c.contract_type
where c.employee_id = e.id and c.state = 'running' and e.employment_type is null;

alter table employees drop constraint employees_resign_reason_check;
alter table employees add constraint employees_resign_reason_check
  check (resign_reason in ('resign', 'end_contract', 'termination', 'retirement', 'death', 'other', 'group_transfer'));

alter table employee_movements drop constraint employee_movements_kind_check;
alter table employee_movements add constraint employee_movements_kind_check
  check (kind in ('promotion', 'demotion', 'transfer', 'rotation', 'wage_adjustment', 'company_transfer'));
alter table employee_movements
  add column to_company_id uuid,
  -- Rekaman karyawan baru di perusahaan tujuan (mutasi antar perusahaan).
  add column new_employee_id uuid;

alter table employee_history drop constraint employee_history_kind_check;
alter table employee_history add constraint employee_history_kind_check
  check (kind in ('join', 'department', 'job', 'branch', 'manager', 'wage', 'resign', 'promotion', 'demotion',
    'transfer', 'grade', 'warning', 'number', 'company', 'employment_type'));

-- Template surat SDM per perusahaan.
create table letter_templates (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null default nullif(current_setting('app.tenant_id', true), '')::uuid references tenants(id) on delete cascade,
  company_id uuid not null,
  kind text not null check (kind in ('appointment', 'decree', 'reference')),
  name text not null check (char_length(name) between 1 and 120),
  title text not null check (char_length(title) between 1 and 200),
  body text not null check (char_length(body) <= 50000),
  signer_name text,
  signer_title text,
  city text,
  is_default boolean not null default false,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, id),
  foreign key (tenant_id, company_id) references companies (tenant_id, id)
);
create unique index letter_templates_default_uidx on letter_templates (tenant_id, company_id, kind) where is_default;

alter table letter_templates enable row level security;
alter table letter_templates force row level security;
create policy tenant_isolation on letter_templates
  using (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  with check (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
grant select, insert, update, delete on letter_templates to app_user;

alter table contracts drop constraint contracts_end_reason_check;
alter table contracts add constraint contracts_end_reason_check
  check (end_reason in ('resign', 'end_contract', 'termination', 'retirement', 'death', 'other', 'group_transfer'));
