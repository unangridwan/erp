-- Proyek kelas ClickUp (P4): ruang kerja & folder, privasi proyek, akses per orang, tamu portal, favorit.

create table project_spaces (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null default nullif(current_setting('app.tenant_id', true), '')::uuid references tenants(id) on delete cascade,
  company_id uuid not null,
  name text not null check (length(name) between 1 and 80),
  icon text check (icon is null or char_length(icon) <= 16),
  color text not null default '#2563eb' check (color ~ '^#[0-9a-fA-F]{6}$'),
  -- company = semua pembaca proyek di perusahaan; private = hanya anggota ruang.
  privacy text not null default 'company' check (privacy in ('company', 'private')),
  sequence integer not null default 10,
  -- Ruang "Umum": tempat proyek yang dibuat tanpa memilih ruang.
  is_default boolean not null default false,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, id),
  check (not (is_default and privacy = 'private')),
  foreign key (tenant_id, company_id) references companies (tenant_id, id) on delete cascade
);
create index project_spaces_company_idx on project_spaces (company_id, sequence);
create unique index project_spaces_default_idx on project_spaces (company_id) where is_default;

create table project_space_members (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null default nullif(current_setting('app.tenant_id', true), '')::uuid references tenants(id) on delete cascade,
  space_id uuid not null,
  user_id uuid not null references users(id) on delete cascade,
  role text not null check (role in ('owner', 'editor', 'viewer')),
  created_at timestamptz not null default now(),
  unique (space_id, user_id),
  foreign key (tenant_id, space_id) references project_spaces (tenant_id, id) on delete cascade
);
create index project_space_members_user_idx on project_space_members (user_id);

create table project_folders (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null default nullif(current_setting('app.tenant_id', true), '')::uuid references tenants(id) on delete cascade,
  space_id uuid not null,
  name text not null check (length(name) between 1 and 80),
  sequence integer not null default 10,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, id),
  foreign key (tenant_id, space_id) references project_spaces (tenant_id, id) on delete cascade
);
create index project_folders_space_idx on project_folders (space_id, sequence);

alter table projects add column space_id uuid;
alter table projects add column folder_id uuid;
-- space = mengikuti ruang; private = hanya manajer, anggota, orang yang diberi akses, dan pemilik ruang.
alter table projects add column privacy text not null default 'space' check (privacy in ('space', 'private'));
alter table projects add foreign key (tenant_id, space_id) references project_spaces (tenant_id, id);
alter table projects add foreign key (tenant_id, folder_id) references project_folders (tenant_id, id)
  on delete set null (folder_id);
create index projects_space_idx on projects (space_id, folder_id);
create index projects_folder_idx on projects (folder_id) where folder_id is not null;

-- Akses per pengguna di satu proyek (termasuk yang bukan karyawan); mengalahkan peran dari ruang.
create table project_access (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null default nullif(current_setting('app.tenant_id', true), '')::uuid references tenants(id) on delete cascade,
  project_id uuid not null,
  user_id uuid not null references users(id) on delete cascade,
  role text not null check (role in ('owner', 'editor', 'viewer')),
  created_at timestamptz not null default now(),
  unique (project_id, user_id),
  foreign key (tenant_id, project_id) references projects (tenant_id, id) on delete cascade
);
create index project_access_user_idx on project_access (user_id);

-- Tamu: kontak pelanggan dengan akun portal; hanya melihat tugas yang ditandai visible_to_guest.
create table project_guests (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null default nullif(current_setting('app.tenant_id', true), '')::uuid references tenants(id) on delete cascade,
  project_id uuid not null,
  partner_id uuid not null,
  can_comment boolean not null default true,
  created_by uuid,
  created_at timestamptz not null default now(),
  unique (project_id, partner_id),
  foreign key (tenant_id, project_id) references projects (tenant_id, id) on delete cascade,
  foreign key (tenant_id, partner_id) references partners (tenant_id, id) on delete cascade
);
create index project_guests_partner_idx on project_guests (partner_id);

create table project_favorites (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null default nullif(current_setting('app.tenant_id', true), '')::uuid references tenants(id) on delete cascade,
  project_id uuid not null,
  user_id uuid not null references users(id) on delete cascade,
  created_at timestamptz not null default now(),
  unique (user_id, project_id),
  foreign key (tenant_id, project_id) references projects (tenant_id, id) on delete cascade
);
create index project_favorites_project_idx on project_favorites (project_id);

alter table project_tasks add column visible_to_guest boolean not null default false;

-- Halaman Docs milik ruang (selain halaman perusahaan & halaman proyek).
alter table doc_pages add column space_id uuid;
alter table doc_pages add foreign key (tenant_id, space_id) references project_spaces (tenant_id, id);
alter table doc_pages add check (project_id is null or space_id is null);
create index doc_pages_space_idx on doc_pages (space_id) where space_id is not null;

-- Proyek lama masuk ruang bawaan "Umum" per perusahaan.
insert into project_spaces (tenant_id, company_id, name, icon, is_default)
  select distinct p.tenant_id, p.company_id, 'Umum', '📁', true from projects p;
update projects p set space_id = s.id from project_spaces s where s.company_id = p.company_id and s.is_default;

-- Satu sumber kebenaran peran akses (0 = tidak terlihat, 1 = lihat & komentar, 2 = ubah, 3 = kelola). `manage` =
-- pemegang izin project.manage. Dipanggil dengan hak pemanggil, jadi RLS tenant tetap berlaku.
create function project_space_role(sid uuid, uid uuid, manage boolean) returns integer
language sql stable as $$
  select case
    when manage then 3
    when m.role = 'owner' then 3
    when m.role = 'editor' then 2
    when m.role = 'viewer' then 1
    when s.privacy = 'company' then 2
    else 0 end
  from project_spaces s
  left join project_space_members m on m.space_id = s.id and m.user_id = uid
  where s.id = sid
$$;

create function project_role(pid uuid, uid uuid, manage boolean) returns integer
language sql stable as $$
  select case
    when manage or p.manager_id = uid then 3
    when m.role = 'owner' then 3
    when a.role = 'owner' then 3
    when a.role = 'editor' then 2
    when a.role = 'viewer' then 1
    when exists (select 1 from project_members pm join employees e on e.id = pm.employee_id
      where pm.project_id = p.id and e.user_id = uid) then 2
    when p.privacy = 'private' then 0
    when m.role = 'editor' then 2
    when m.role = 'viewer' then 1
    when s.id is null or s.privacy = 'company' then 2
    else 0 end
  from projects p
  left join project_spaces s on s.id = p.space_id
  left join project_space_members m on m.space_id = p.space_id and m.user_id = uid
  left join project_access a on a.project_id = p.id and a.user_id = uid
  where p.id = pid
$$;

do $$
declare t text;
begin
  foreach t in array array['project_spaces', 'project_space_members', 'project_folders', 'project_access',
    'project_guests', 'project_favorites'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format(
      'create policy tenant_isolation on %I using (tenant_id = nullif(current_setting(''app.tenant_id'', true), '''')::uuid) with check (tenant_id = nullif(current_setting(''app.tenant_id'', true), '''')::uuid)',
      t);
    execute format('grant select, insert, update, delete on %I to app_user', t);
  end loop;
end $$;
