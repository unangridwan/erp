-- Modul Dokumen (DMS): isi file, folder & hak akses, dokumen, versi, tautan berbagi.

create table dms_blobs (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null default nullif(current_setting('app.tenant_id', true), '')::uuid references tenants(id) on delete cascade,
  sha256 text not null check (char_length(sha256) = 64),
  size bigint not null check (size >= 0),
  mime text not null,
  data bytea not null,
  created_by uuid,
  created_at timestamptz not null default now(),
  unique (tenant_id, id),
  unique (tenant_id, sha256)
);

create table dms_folders (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null default nullif(current_setting('app.tenant_id', true), '')::uuid references tenants(id) on delete cascade,
  company_id uuid not null,
  parent_id uuid,
  name text not null check (char_length(name) between 1 and 120),
  description text,
  access text not null default 'company' check (access in ('company', 'restricted')),
  sequence integer not null default 10,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, id),
  foreign key (tenant_id, company_id) references companies (tenant_id, id),
  foreign key (tenant_id, parent_id) references dms_folders (tenant_id, id)
);
create unique index dms_folders_name_uq on dms_folders (company_id, coalesce(parent_id, '00000000-0000-0000-0000-000000000000'::uuid), lower(name));

-- Hak akses folder terbatas: satu baris per pengguna / peran / departemen.
create table dms_folder_access (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null default nullif(current_setting('app.tenant_id', true), '')::uuid references tenants(id) on delete cascade,
  folder_id uuid not null,
  user_id uuid,
  role_id uuid,
  department_id uuid,
  level text not null default 'read' check (level in ('read', 'write')),
  unique (tenant_id, id),
  foreign key (tenant_id, folder_id) references dms_folders (tenant_id, id) on delete cascade,
  check (num_nonnulls(user_id, role_id, department_id) = 1)
);
create index dms_folder_access_folder_idx on dms_folder_access (folder_id);

create table dms_documents (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null default nullif(current_setting('app.tenant_id', true), '')::uuid references tenants(id) on delete cascade,
  company_id uuid not null,
  folder_id uuid not null,
  number text not null,
  title text not null check (char_length(title) between 1 and 250),
  description text,
  kind text not null default 'other',
  tags text[] not null default '{}',
  owner_id uuid,
  current_version_id uuid,
  issued_date date,
  valid_until date,
  review_date date,
  res_model text,
  res_id uuid,
  state text not null default 'active' check (state in ('draft', 'in_approval', 'active', 'archived')),
  approval_request_id uuid,
  approved_version_id uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, id),
  unique (tenant_id, company_id, number),
  foreign key (tenant_id, company_id) references companies (tenant_id, id),
  foreign key (tenant_id, folder_id) references dms_folders (tenant_id, id),
  check ((res_model is null) = (res_id is null)),
  check (valid_until is null or issued_date is null or valid_until >= issued_date)
);
create index dms_documents_folder_idx on dms_documents (folder_id) where deleted_at is null;
create index dms_documents_record_idx on dms_documents (res_model, res_id) where res_id is not null;
create index dms_documents_valid_idx on dms_documents (company_id, valid_until) where valid_until is not null;
create index dms_documents_tags_idx on dms_documents using gin (tags);

create table dms_versions (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null default nullif(current_setting('app.tenant_id', true), '')::uuid references tenants(id) on delete cascade,
  document_id uuid not null,
  version integer not null check (version >= 1),
  blob_id uuid not null,
  file_name text not null check (char_length(file_name) between 1 and 255),
  note text,
  created_by uuid,
  created_at timestamptz not null default now(),
  unique (tenant_id, id),
  unique (tenant_id, document_id, version),
  foreign key (tenant_id, document_id) references dms_documents (tenant_id, id) on delete cascade,
  foreign key (tenant_id, blob_id) references dms_blobs (tenant_id, id)
);
alter table dms_documents
  add foreign key (tenant_id, current_version_id) references dms_versions (tenant_id, id) deferrable initially deferred;

-- Tautan berbagi publik (token acak; kedaluwarsa, kata sandi opsional, batas unduhan).
create table dms_shares (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null default nullif(current_setting('app.tenant_id', true), '')::uuid references tenants(id) on delete cascade,
  document_id uuid not null,
  token text not null unique check (char_length(token) >= 32),
  expires_at timestamptz,
  password_hash text,
  max_downloads integer check (max_downloads is null or max_downloads > 0),
  downloads integer not null default 0,
  revoked_at timestamptz,
  last_access_at timestamptz,
  created_by uuid,
  created_at timestamptz not null default now(),
  unique (tenant_id, id),
  foreign key (tenant_id, document_id) references dms_documents (tenant_id, id) on delete cascade
);

do $$
declare t text;
begin
  foreach t in array array['dms_blobs', 'dms_folders', 'dms_folder_access', 'dms_documents', 'dms_versions', 'dms_shares'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format(
      'create policy tenant_isolation on %I using (tenant_id = nullif(current_setting(''app.tenant_id'', true), '''')::uuid) with check (tenant_id = nullif(current_setting(''app.tenant_id'', true), '''')::uuid)',
      t);
    execute format('grant select, insert, update, delete on %I to app_user', t);
  end loop;
end $$;
