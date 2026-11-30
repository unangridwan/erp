-- Notifikasi push web: langganan per perangkat (Web Push API), preferensi kelompok notifikasi per pengguna, dan outbox
-- push pada notifikasi (dikirim job setelah transaksi selesai, seperti email).

create table push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null default nullif(current_setting('app.tenant_id', true), '')::uuid references tenants(id) on delete cascade,
  user_id uuid not null,
  endpoint text not null check (char_length(endpoint) between 10 and 1000),
  p256dh text not null,
  auth text not null,
  user_agent text,
  failures smallint not null default 0,
  last_used_at timestamptz,
  created_at timestamptz not null default now(),
  unique (tenant_id, id),
  unique (tenant_id, endpoint),
  foreign key (tenant_id, user_id) references users (tenant_id, id) on delete cascade
);
create index push_subscriptions_user_idx on push_subscriptions (user_id);

alter table push_subscriptions enable row level security;
alter table push_subscriptions force row level security;
create policy tenant_isolation on push_subscriptions
  using (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  with check (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
grant select, insert, update, delete on push_subscriptions to app_user;

alter table users add column push_kinds text[] not null default '{approval,mention,reminder,alert}';
alter table notifications add column push_state text check (push_state in ('pending', 'sent', 'failed', 'skipped'));
create index notifications_push_pending_idx on notifications (created_at) where push_state = 'pending';
