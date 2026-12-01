-- C4: matriks kompetensi — katalog kompetensi, kebutuhan per jabatan, tingkat karyawan, kompetensi yang diajarkan
-- pelatihan (peserta lulus naik ke tingkat itu).

create table skills (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null default nullif(current_setting('app.tenant_id', true), '')::uuid references tenants(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 120),
  category text,
  description text,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, id)
);
create unique index skills_name_uidx on skills (tenant_id, lower(name));

create table job_skill_requirements (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null default nullif(current_setting('app.tenant_id', true), '')::uuid references tenants(id) on delete cascade,
  job_id uuid not null,
  skill_id uuid not null,
  required_level smallint not null check (required_level between 1 and 5),
  created_at timestamptz not null default now(),
  unique (tenant_id, job_id, skill_id),
  foreign key (tenant_id, job_id) references job_positions (tenant_id, id) on delete cascade,
  foreign key (tenant_id, skill_id) references skills (tenant_id, id) on delete cascade
);

create table employee_skills (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null default nullif(current_setting('app.tenant_id', true), '')::uuid references tenants(id) on delete cascade,
  employee_id uuid not null,
  skill_id uuid not null,
  level smallint not null check (level between 1 and 5),
  assessed_date date not null default current_date,
  source text not null default 'manual' check (source in ('manual', 'training')),
  note text,
  updated_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, employee_id, skill_id),
  foreign key (tenant_id, employee_id) references employees (tenant_id, id) on delete cascade,
  foreign key (tenant_id, skill_id) references skills (tenant_id, id) on delete cascade
);
create index employee_skills_skill_idx on employee_skills (skill_id);

create table training_skills (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null default nullif(current_setting('app.tenant_id', true), '')::uuid references tenants(id) on delete cascade,
  training_id uuid not null,
  skill_id uuid not null,
  level smallint not null check (level between 1 and 5),
  unique (tenant_id, training_id, skill_id),
  foreign key (tenant_id, training_id) references trainings (tenant_id, id) on delete cascade,
  foreign key (tenant_id, skill_id) references skills (tenant_id, id) on delete cascade
);
create index training_skills_skill_idx on training_skills (skill_id);

do $$
declare t text;
begin
  foreach t in array array['skills', 'job_skill_requirements', 'employee_skills', 'training_skills'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format(
      'create policy tenant_isolation on %I using (tenant_id = nullif(current_setting(''app.tenant_id'', true), '''')::uuid) with check (tenant_id = nullif(current_setting(''app.tenant_id'', true), '''')::uuid)',
      t);
    execute format('grant select, insert, update, delete on %I to app_user', t);
  end loop;
end $$;
