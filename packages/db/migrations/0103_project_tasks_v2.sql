-- Proyek kelas ClickUp (P1): status per proyek, tugas kaya (banyak penanggung jawab, tanggal mulai, tag, field kustom),
-- checklist, dependensi, field kustom proyek, dan view tersimpan.

-- Status: null project_id = status bawaan perusahaan; proyek boleh punya daftar status sendiri.
alter table project_stages add column project_id uuid;
alter table project_stages add column color text not null default '#64748b' check (color ~ '^#[0-9a-fA-F]{6}$');
alter table project_stages add column category text not null default 'active'
  check (category in ('todo', 'active', 'done'));
alter table project_stages
  add foreign key (tenant_id, project_id) references projects (tenant_id, id) on delete cascade;
update project_stages set category = 'done', color = '#16a34a' where is_done;
update project_stages s set category = 'todo', color = '#94a3b8'
  where not is_done and sequence = (
    select min(x.sequence) from project_stages x where x.company_id = s.company_id and not x.is_done
  );
update project_stages set color = '#2563eb' where category = 'active';
-- is_done (dipakai KPI/peringatan/penagihan) selalu selaras dengan kategori.
create function project_stage_sync() returns trigger language plpgsql as $$
begin
  if tg_op = 'UPDATE' and new.category is distinct from old.category then
    new.is_done := new.category = 'done';
  elsif tg_op = 'UPDATE' and new.is_done is distinct from old.is_done then
    new.category := case when new.is_done then 'done' else 'active' end;
  elsif new.is_done then
    new.category := 'done';
  elsif new.category = 'done' then
    new.is_done := true;
  end if;
  return new;
end $$;
create trigger project_stage_sync before insert or update on project_stages
  for each row execute function project_stage_sync();
create index project_stages_scope_idx on project_stages (company_id, project_id, sequence);

alter table project_tasks add column date_start date;
alter table project_tasks add column tags text[] not null default '{}';
alter table project_tasks add column custom_values jsonb not null default '{}'::jsonb;
alter table project_tasks add column description_doc jsonb;
alter table project_tasks add column completed_by uuid;
alter table project_tasks add constraint project_tasks_dates_check
  check (date_start is null or date_deadline is null or date_start <= date_deadline);
create index project_tasks_tags_idx on project_tasks using gin (tags);

create table project_task_assignees (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null default nullif(current_setting('app.tenant_id', true), '')::uuid references tenants(id) on delete cascade,
  task_id uuid not null,
  employee_id uuid not null,
  sequence integer not null default 10,
  unique (tenant_id, task_id, employee_id),
  foreign key (tenant_id, task_id) references project_tasks (tenant_id, id) on delete cascade,
  foreign key (tenant_id, employee_id) references employees (tenant_id, id) on delete cascade
);
create index project_task_assignees_employee_idx on project_task_assignees (employee_id);
insert into project_task_assignees (tenant_id, task_id, employee_id)
  select tenant_id, id, assignee_id from project_tasks where assignee_id is not null;

create table project_task_checklists (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null default nullif(current_setting('app.tenant_id', true), '')::uuid references tenants(id) on delete cascade,
  task_id uuid not null,
  name text not null check (char_length(name) between 1 and 300),
  done boolean not null default false,
  done_at timestamptz,
  assignee_id uuid,
  sequence integer not null default 10,
  created_at timestamptz not null default now(),
  unique (tenant_id, id),
  foreign key (tenant_id, task_id) references project_tasks (tenant_id, id) on delete cascade,
  foreign key (tenant_id, assignee_id) references employees (tenant_id, id) on delete set null
);
create index project_task_checklists_task_idx on project_task_checklists (task_id, sequence);

-- Dependensi finish→start: task_id baru bisa selesai setelah depends_on_id selesai.
create table project_task_dependencies (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null default nullif(current_setting('app.tenant_id', true), '')::uuid references tenants(id) on delete cascade,
  task_id uuid not null,
  depends_on_id uuid not null,
  kind text not null default 'blocks' check (kind in ('blocks')),
  created_at timestamptz not null default now(),
  unique (tenant_id, task_id, depends_on_id),
  check (task_id <> depends_on_id),
  foreign key (tenant_id, task_id) references project_tasks (tenant_id, id) on delete cascade,
  foreign key (tenant_id, depends_on_id) references project_tasks (tenant_id, id) on delete cascade
);
create index project_task_dependencies_dep_idx on project_task_dependencies (depends_on_id);

create table project_custom_fields (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null default nullif(current_setting('app.tenant_id', true), '')::uuid references tenants(id) on delete cascade,
  project_id uuid not null,
  name text not null check (char_length(name) between 1 and 80),
  field_type text not null check (field_type in
    ('text', 'number', 'currency', 'date', 'select', 'multi_select', 'checkbox', 'person', 'url', 'progress')),
  options jsonb not null default '[]'::jsonb,
  sequence integer not null default 10,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, id),
  foreign key (tenant_id, project_id) references projects (tenant_id, id) on delete cascade
);
create index project_custom_fields_project_idx on project_custom_fields (project_id, sequence);

-- View tersimpan: user_id null = dibagikan ke semua anggota proyek.
create table project_views (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null default nullif(current_setting('app.tenant_id', true), '')::uuid references tenants(id) on delete cascade,
  project_id uuid,
  user_id uuid,
  name text not null check (char_length(name) between 1 and 80),
  kind text not null check (kind in ('list', 'board', 'calendar', 'gantt', 'table')),
  config jsonb not null default '{}'::jsonb,
  sequence integer not null default 10,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, id),
  foreign key (tenant_id, project_id) references projects (tenant_id, id) on delete cascade
);
create index project_views_project_idx on project_views (project_id, sequence);

do $$
declare t text;
begin
  foreach t in array array['project_task_assignees', 'project_task_checklists', 'project_task_dependencies',
    'project_custom_fields', 'project_views'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format(
      'create policy tenant_isolation on %I using (tenant_id = nullif(current_setting(''app.tenant_id'', true), '''')::uuid) with check (tenant_id = nullif(current_setting(''app.tenant_id'', true), '''')::uuid)',
      t);
    execute format('grant select, insert, update, delete on %I to app_user', t);
  end loop;
end $$;
