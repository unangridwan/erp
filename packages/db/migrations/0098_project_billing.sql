-- Proyek D1b: dimensi proyek pada transaksi, milestone penagihan.

alter table account_move_lines add column project_id uuid;
create index account_move_lines_project_idx on account_move_lines (project_id) where project_id is not null;
alter table sale_orders add column project_id uuid;
alter table purchase_orders add column project_id uuid;
alter table expense_claim_lines add column project_id uuid;

create table project_milestones (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null default nullif(current_setting('app.tenant_id', true), '')::uuid references tenants(id) on delete cascade,
  project_id uuid not null,
  name text not null check (char_length(name) between 1 and 200),
  amount numeric(20, 2) not null check (amount >= 0),
  date_deadline date,
  reached_at date,
  sequence integer not null default 10,
  invoice_line_id uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, id),
  foreign key (tenant_id, project_id) references projects (tenant_id, id) on delete cascade
);
create index project_milestones_project_idx on project_milestones (project_id, sequence);
alter table project_milestones enable row level security;
alter table project_milestones force row level security;
create policy tenant_isolation on project_milestones
  using (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  with check (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
grant select, insert, update, delete on project_milestones to app_user;

-- Penanda tertagih: faktur (dokumen) yang menagih timesheet/milestone. Dianggap tertagih selama fakturnya masih ada
-- dan belum dibalik; baris draf faktur bisa dibuat ulang saat diubah, jadi tautan per dokumen, bukan per baris.
alter table timesheets add column invoice_move_id uuid;
alter table project_milestones add column invoice_move_id uuid;
create index timesheets_invoice_move_idx on timesheets (invoice_move_id) where invoice_move_id is not null;
