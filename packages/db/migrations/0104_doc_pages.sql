-- Docs/Wiki ala Notion (P2): halaman bertingkat per perusahaan atau per proyek, isi Tiptap JSON, riwayat versi,
-- favorit, dan file gambar (blob DMS) yang ditempel di halaman.

create table doc_pages (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null default nullif(current_setting('app.tenant_id', true), '')::uuid references tenants(id) on delete cascade,
  company_id uuid not null,
  project_id uuid,
  parent_id uuid,
  title text not null default '' check (char_length(title) <= 200),
  icon text check (icon is null or char_length(icon) <= 16),
  content jsonb not null default '{"type":"doc","content":[]}'::jsonb,
  content_text text not null default '',
  -- Pengguna yang disebut di isi saat ini: notifikasi hanya untuk sebutan baru.
  mention_ids uuid[] not null default '{}',
  sequence integer not null default 10,
  is_template boolean not null default false,
  locked boolean not null default false,
  created_by uuid,
  updated_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  archived_at timestamptz,
  unique (tenant_id, id),
  foreign key (tenant_id, company_id) references companies (tenant_id, id) on delete cascade,
  foreign key (tenant_id, project_id) references projects (tenant_id, id) on delete cascade,
  foreign key (tenant_id, parent_id) references doc_pages (tenant_id, id) on delete cascade,
  check (parent_id is null or parent_id <> id)
);
create index doc_pages_scope_idx on doc_pages (company_id, project_id, parent_id, sequence);
create index doc_pages_parent_idx on doc_pages (parent_id);

create table doc_page_versions (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null default nullif(current_setting('app.tenant_id', true), '')::uuid references tenants(id) on delete cascade,
  page_id uuid not null,
  title text not null,
  content jsonb not null,
  -- true = disimpan manual ("Simpan versi"), false = otomatis saat penyuntingan.
  manual boolean not null default false,
  created_by uuid,
  created_at timestamptz not null default now(),
  unique (tenant_id, id),
  foreign key (tenant_id, page_id) references doc_pages (tenant_id, id) on delete cascade
);
create index doc_page_versions_page_idx on doc_page_versions (page_id, created_at desc);

create table doc_page_favorites (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null default nullif(current_setting('app.tenant_id', true), '')::uuid references tenants(id) on delete cascade,
  user_id uuid not null,
  page_id uuid not null,
  created_at timestamptz not null default now(),
  unique (tenant_id, user_id, page_id),
  foreign key (tenant_id, page_id) references doc_pages (tenant_id, id) on delete cascade
);

-- Gambar di halaman: isi di dms_blobs (dedupe sha256, driver db/s3); akses lewat halaman, bukan folder DMS.
create table doc_page_files (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null default nullif(current_setting('app.tenant_id', true), '')::uuid references tenants(id) on delete cascade,
  page_id uuid not null,
  blob_id uuid not null,
  file_name text not null check (char_length(file_name) between 1 and 255),
  created_by uuid,
  created_at timestamptz not null default now(),
  unique (tenant_id, id),
  foreign key (tenant_id, page_id) references doc_pages (tenant_id, id) on delete cascade,
  foreign key (tenant_id, blob_id) references dms_blobs (tenant_id, id)
);
create index doc_page_files_page_idx on doc_page_files (page_id);
create index doc_page_files_blob_idx on doc_page_files (blob_id);

do $$
declare t text;
begin
  foreach t in array array['doc_pages', 'doc_page_versions', 'doc_page_favorites', 'doc_page_files'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format(
      'create policy tenant_isolation on %I using (tenant_id = nullif(current_setting(''app.tenant_id'', true), '''')::uuid) with check (tenant_id = nullif(current_setting(''app.tenant_id'', true), '''')::uuid)',
      t);
    execute format('grant select, insert, update, delete on %I to app_user', t);
  end loop;
end $$;
