-- Modul Proyek: proyek, tahap tugas, anggota, tugas (kanban), timesheet.

create table projects (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null default nullif(current_setting('app.tenant_id', true), '')::uuid references tenants(id) on delete cascade,
  company_id uuid not null,
  code text not null,
  name text not null check (char_length(name) between 1 and 200),
  partner_id uuid,
  manager_id uuid,
  date_start date,
  date_end date,
  state text not null default 'active' check (state in ('draft', 'active', 'on_hold', 'done', 'cancel')),
  budget_hours numeric(12, 2),
  budget_cost numeric(20, 2),
  billing_type text not null default 'none' check (billing_type in ('none', 'time_material', 'fixed', 'milestone')),
  bill_rate numeric(20, 2),
  fixed_price numeric(20, 2),
  product_id uuid,
  branch_id uuid,
  business_unit_id uuid,
  profit_center_id uuid,
  description text,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, id),
  unique (tenant_id, company_id, code),
  foreign key (tenant_id, company_id) references companies (tenant_id, id),
  foreign key (tenant_id, partner_id) references partners (tenant_id, id),
  check (date_end is null or date_start is null or date_end >= date_start),
  check (budget_hours is null or budget_hours >= 0),
  check (budget_cost is null or budget_cost >= 0),
  check (bill_rate is null or bill_rate >= 0)
);
create index projects_company_state_idx on projects (company_id, state);

create table project_stages (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null default nullif(current_setting('app.tenant_id', true), '')::uuid references tenants(id) on delete cascade,
  company_id uuid not null,
  name text not null check (char_length(name) between 1 and 80),
  sequence integer not null default 10,
  is_done boolean not null default false,
  fold boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, id),
  foreign key (tenant_id, company_id) references companies (tenant_id, id)
);

create table project_members (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null default nullif(current_setting('app.tenant_id', true), '')::uuid references tenants(id) on delete cascade,
  project_id uuid not null,
  employee_id uuid not null,
  role text,
  cost_rate numeric(20, 2) check (cost_rate is null or cost_rate >= 0),
  bill_rate numeric(20, 2) check (bill_rate is null or bill_rate >= 0),
  created_at timestamptz not null default now(),
  unique (tenant_id, project_id, employee_id),
  foreign key (tenant_id, project_id) references projects (tenant_id, id) on delete cascade,
  foreign key (tenant_id, employee_id) references employees (tenant_id, id) on delete cascade
);

create table project_tasks (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null default nullif(current_setting('app.tenant_id', true), '')::uuid references tenants(id) on delete cascade,
  project_id uuid not null,
  parent_id uuid,
  stage_id uuid,
  name text not null check (char_length(name) between 1 and 300),
  assignee_id uuid,
  priority text not null default 'normal' check (priority in ('low', 'normal', 'high', 'urgent')),
  date_deadline date,
  estimate_hours numeric(10, 2) check (estimate_hours is null or estimate_hours >= 0),
  sequence integer not null default 10,
  description text,
  done_at timestamptz,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, id),
  foreign key (tenant_id, project_id) references projects (tenant_id, id) on delete cascade,
  foreign key (tenant_id, parent_id) references project_tasks (tenant_id, id) on delete cascade,
  foreign key (tenant_id, stage_id) references project_stages (tenant_id, id) on delete set null,
  foreign key (tenant_id, assignee_id) references employees (tenant_id, id) on delete set null
);
create index project_tasks_project_idx on project_tasks (project_id, stage_id, sequence);

create table timesheets (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null default nullif(current_setting('app.tenant_id', true), '')::uuid references tenants(id) on delete cascade,
  company_id uuid not null,
  employee_id uuid not null,
  project_id uuid not null,
  task_id uuid,
  date date not null,
  hours numeric(5, 2) not null check (hours > 0 and hours <= 24),
  description text,
  billable boolean not null default true,
  state text not null default 'draft' check (state in ('draft', 'submitted', 'approved', 'rejected')),
  cost_rate numeric(20, 2),
  cost_amount numeric(20, 2),
  bill_rate numeric(20, 2),
  invoice_line_id uuid,
  reject_reason text,
  approved_by uuid,
  approved_at timestamptz,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, id),
  foreign key (tenant_id, company_id) references companies (tenant_id, id),
  foreign key (tenant_id, employee_id) references employees (tenant_id, id) on delete cascade,
  foreign key (tenant_id, project_id) references projects (tenant_id, id) on delete cascade,
  foreign key (tenant_id, task_id) references project_tasks (tenant_id, id) on delete set null
);
create index timesheets_employee_date_idx on timesheets (employee_id, date);
create index timesheets_project_idx on timesheets (project_id, state);

do $$
declare t text;
begin
  foreach t in array array['projects', 'project_stages', 'project_members', 'project_tasks', 'timesheets'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format(
      'create policy tenant_isolation on %I using (tenant_id = nullif(current_setting(''app.tenant_id'', true), '''')::uuid) with check (tenant_id = nullif(current_setting(''app.tenant_id'', true), '''')::uuid)',
      t);
    execute format('grant select, insert, update, delete on %I to app_user', t);
  end loop;
end $$;
