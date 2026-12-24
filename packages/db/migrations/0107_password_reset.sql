-- Ganti & atur ulang kata sandi pengguna internal: tautan sekali pakai lewat email.
alter table users add column password_changed_at timestamptz;

create table password_resets (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade
    default nullif(current_setting('app.tenant_id', true), '')::uuid,
  user_id uuid not null references users(id) on delete cascade,
  token_hash text not null unique,
  -- Admin yang meminta tautan; kosong = diminta sendiri lewat "Lupa kata sandi".
  requested_by uuid references users(id) on delete set null,
  expires_at timestamptz not null,
  used_at timestamptz,
  created_at timestamptz not null default now()
);
create index password_resets_user_idx on password_resets (user_id);

alter table password_resets enable row level security;
alter table password_resets force row level security;
create policy tenant_isolation on password_resets
  using (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  with check (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
grant select, insert, update, delete on password_resets to app_user;
