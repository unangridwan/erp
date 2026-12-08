-- Proyek kelas ClickUp (P3): timer, tugas berulang, pengikut tugas, template proyek, otomasi proyek.

-- Template proyek: tidak tampil di daftar proyek biasa, tidak ikut KPI/peringatan (status draft).
alter table projects add column is_template boolean not null default false;

-- Tugas berulang: aturan pada kejadian yang sedang berjalan; kejadian berikutnya menunjuk akar rangkaian.
alter table project_tasks add column recurrence jsonb;
alter table project_tasks add column recurrence_parent_id uuid;
create index project_tasks_recurrence_idx on project_tasks (recurrence_parent_id)
  where recurrence_parent_id is not null;

-- Satu timer berjalan per pengguna.
create table project_timers (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null default nullif(current_setting('app.tenant_id', true), '')::uuid references tenants(id) on delete cascade,
  user_id uuid not null,
  employee_id uuid not null,
  project_id uuid not null,
  task_id uuid,
  started_at timestamptz not null default now(),
  unique (tenant_id, user_id),
  foreign key (tenant_id, employee_id) references employees (tenant_id, id) on delete cascade,
  foreign key (tenant_id, project_id) references projects (tenant_id, id) on delete cascade,
  foreign key (tenant_id, task_id) references project_tasks (tenant_id, id) on delete cascade
);

create table project_task_watchers (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null default nullif(current_setting('app.tenant_id', true), '')::uuid references tenants(id) on delete cascade,
  task_id uuid not null,
  user_id uuid not null,
  created_at timestamptz not null default now(),
  unique (tenant_id, task_id, user_id),
  foreign key (tenant_id, task_id) references project_tasks (tenant_id, id) on delete cascade
);
create index project_task_watchers_user_idx on project_task_watchers (user_id);

create table project_automations (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null default nullif(current_setting('app.tenant_id', true), '')::uuid references tenants(id) on delete cascade,
  project_id uuid not null,
  name text not null check (length(name) between 1 and 120),
  active boolean not null default true,
  trigger jsonb not null,
  conditions jsonb not null default '{}'::jsonb,
  actions jsonb not null,
  run_count integer not null default 0,
  last_run_at timestamptz,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (tenant_id, project_id) references projects (tenant_id, id) on delete cascade
);
create index project_automations_project_idx on project_automations (project_id) where active;

-- De-dup pemberitahuan & pemicu berbasis tanggal: satu kali per tugas per jenis per tanggal.
create table project_task_notices (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null default nullif(current_setting('app.tenant_id', true), '')::uuid references tenants(id) on delete cascade,
  task_id uuid not null,
  kind text not null,
  sent_on date not null,
  unique (tenant_id, task_id, kind, sent_on),
  foreign key (tenant_id, task_id) references project_tasks (tenant_id, id) on delete cascade
);

-- Pembuat & penanggung jawab tugas yang sudah ada menjadi pengikut.
insert into project_task_watchers (tenant_id, task_id, user_id)
  select t.tenant_id, t.id, t.created_by from project_tasks t where t.created_by is not null
  union
  select a.tenant_id, a.task_id, e.user_id from project_task_assignees a
    join employees e on e.id = a.employee_id where e.user_id is not null
  on conflict do nothing;

do $$
declare t text;
begin
  foreach t in array array['project_timers', 'project_task_watchers', 'project_automations',
    'project_task_notices'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format(
      'create policy tenant_isolation on %I using (tenant_id = nullif(current_setting(''app.tenant_id'', true), '''')::uuid) with check (tenant_id = nullif(current_setting(''app.tenant_id'', true), '''')::uuid)',
      t);
    execute format('grant select, insert, update, delete on %I to app_user', t);
  end loop;
end $$;
