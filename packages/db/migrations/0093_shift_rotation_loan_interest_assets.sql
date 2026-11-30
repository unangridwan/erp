-- Pinjaman berbunga (flat/anuitas) dengan jadwal angsuran, aset perusahaan yang dipegang karyawan, dan aksi checklist
-- offboarding "kembalikan aset". (Penugasan shift massal & rotasi memakai shift_assignments yang ada.)

alter table employee_loans add column interest_method text not null default 'none'
  check (interest_method in ('none', 'flat', 'annuity'));
alter table employee_loans add column interest_rate numeric(6, 3) not null default 0 check (interest_rate >= 0 and interest_rate <= 100);
alter table employee_loans add column tenor_months smallint check (tenor_months is null or tenor_months between 1 and 120);
alter table payslip_lines add column loan_interest boolean not null default false;
alter table payroll_settings add column loan_interest_account_id uuid;
update payroll_settings s set
  loan_interest_account_id = coalesce(
    (select id from accounts a where a.company_id = s.company_id and a.code = '4-9200'),
    (select id from accounts a where a.company_id = s.company_id and a.code = '4-9000'));

create table employee_assets (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null default nullif(current_setting('app.tenant_id', true), '')::uuid references tenants(id) on delete cascade,
  company_id uuid not null,
  employee_id uuid not null,
  asset_id uuid,
  name text not null check (char_length(name) between 1 and 200),
  code text,
  issued_date date not null,
  condition_out text,
  returned_date date,
  condition_in text,
  state text not null default 'held' check (state in ('held', 'returned', 'lost')),
  note text,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, id),
  foreign key (tenant_id, company_id) references companies (tenant_id, id),
  foreign key (tenant_id, employee_id) references employees (tenant_id, id) on delete cascade,
  foreign key (tenant_id, asset_id) references assets (tenant_id, id),
  check (returned_date is null or returned_date >= issued_date)
);
create index employee_assets_employee_idx on employee_assets (employee_id, state);

alter table employee_assets enable row level security;
alter table employee_assets force row level security;
create policy tenant_isolation on employee_assets
  using (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  with check (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
grant select, insert, update, delete on employee_assets to app_user;

alter table hr_checklist_template_items drop constraint hr_checklist_template_items_action_check;
alter table hr_checklist_template_items add constraint hr_checklist_template_items_action_check
  check (action is null or action in ('severance', 'deactivate_user', 'return_assets'));
alter table hr_checklist_tasks drop constraint hr_checklist_tasks_action_check;
alter table hr_checklist_tasks add constraint hr_checklist_tasks_action_check
  check (action is null or action in ('severance', 'deactivate_user', 'return_assets'));
