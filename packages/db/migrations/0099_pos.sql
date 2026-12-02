-- Modul Kasir (POS): konfigurasi kasir, metode bayar, sesi kasir, transaksi, pembayaran, kas masuk/keluar.

create table pos_configs (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null default nullif(current_setting('app.tenant_id', true), '')::uuid references tenants(id) on delete cascade,
  company_id uuid not null,
  name text not null check (char_length(name) between 1 and 120),
  warehouse_id uuid not null,
  journal_id uuid,
  prices_include_tax boolean not null default true,
  pricelist_id uuid,
  partner_id uuid,
  branch_id uuid,
  difference_account_id uuid,
  receipt_header text,
  receipt_footer text,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, id),
  unique (tenant_id, company_id, name),
  foreign key (tenant_id, company_id) references companies (tenant_id, id),
  foreign key (tenant_id, warehouse_id) references warehouses (tenant_id, id),
  foreign key (tenant_id, journal_id) references journals (tenant_id, id),
  foreign key (tenant_id, partner_id) references partners (tenant_id, id),
  foreign key (tenant_id, difference_account_id) references accounts (tenant_id, id)
);

create table pos_payment_methods (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null default nullif(current_setting('app.tenant_id', true), '')::uuid references tenants(id) on delete cascade,
  config_id uuid not null,
  name text not null check (char_length(name) between 1 and 80),
  kind text not null default 'cash' check (kind in ('cash', 'bank', 'qris', 'card', 'transfer')),
  journal_id uuid not null,
  sequence integer not null default 10,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, id),
  foreign key (tenant_id, config_id) references pos_configs (tenant_id, id) on delete cascade,
  foreign key (tenant_id, journal_id) references journals (tenant_id, id)
);

create table pos_sessions (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null default nullif(current_setting('app.tenant_id', true), '')::uuid references tenants(id) on delete cascade,
  company_id uuid not null,
  config_id uuid not null,
  name text not null,
  user_id uuid not null,
  state text not null default 'open' check (state in ('open', 'closed')),
  opened_at timestamptz not null default now(),
  closed_at timestamptz,
  closed_by uuid,
  opening_cash numeric(20, 2) not null default 0 check (opening_cash >= 0),
  expected_cash numeric(20, 2),
  counted_cash numeric(20, 2),
  difference numeric(20, 2),
  move_id uuid,
  note text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, id),
  unique (tenant_id, company_id, name),
  foreign key (tenant_id, company_id) references companies (tenant_id, id),
  foreign key (tenant_id, config_id) references pos_configs (tenant_id, id)
);
-- Satu sesi terbuka per kasir.
create unique index pos_sessions_open_uq on pos_sessions (config_id) where state = 'open';

create table pos_orders (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null default nullif(current_setting('app.tenant_id', true), '')::uuid references tenants(id) on delete cascade,
  company_id uuid not null,
  session_id uuid not null,
  name text not null,
  client_uid text not null check (char_length(client_uid) between 8 and 64),
  ordered_at timestamptz not null default now(),
  user_id uuid,
  partner_id uuid,
  amount_untaxed numeric(20, 2) not null default 0,
  amount_tax numeric(20, 2) not null default 0,
  amount_total numeric(20, 2) not null default 0,
  amount_paid numeric(20, 2) not null default 0,
  amount_change numeric(20, 2) not null default 0,
  state text not null default 'paid' check (state in ('paid', 'invoiced')),
  picking_id uuid,
  invoice_move_id uuid,
  refund_of_id uuid,
  note text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, id),
  unique (tenant_id, company_id, name),
  unique (tenant_id, client_uid),
  foreign key (tenant_id, company_id) references companies (tenant_id, id),
  foreign key (tenant_id, session_id) references pos_sessions (tenant_id, id),
  foreign key (tenant_id, partner_id) references partners (tenant_id, id),
  foreign key (tenant_id, refund_of_id) references pos_orders (tenant_id, id)
);
create index pos_orders_session_idx on pos_orders (session_id, ordered_at);
create index pos_orders_company_date_idx on pos_orders (company_id, ordered_at);

create table pos_order_lines (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null default nullif(current_setting('app.tenant_id', true), '')::uuid references tenants(id) on delete cascade,
  order_id uuid not null,
  product_id uuid not null,
  lot_id uuid,
  name text not null,
  quantity numeric(16, 4) not null check (quantity <> 0),
  price_unit numeric(20, 2) not null check (price_unit >= 0),
  discount numeric(5, 2) not null default 0 check (discount between 0 and 100),
  tax_ids uuid[] not null default '{}',
  price_subtotal numeric(20, 2) not null default 0,
  price_tax numeric(20, 2) not null default 0,
  price_total numeric(20, 2) not null default 0,
  refund_line_id uuid,
  sequence integer not null default 10,
  unique (tenant_id, id),
  foreign key (tenant_id, order_id) references pos_orders (tenant_id, id) on delete cascade,
  foreign key (tenant_id, product_id) references products (tenant_id, id),
  foreign key (tenant_id, lot_id) references stock_lots (tenant_id, id),
  foreign key (tenant_id, refund_line_id) references pos_order_lines (tenant_id, id)
);
create index pos_order_lines_order_idx on pos_order_lines (order_id);

create table pos_payments (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null default nullif(current_setting('app.tenant_id', true), '')::uuid references tenants(id) on delete cascade,
  order_id uuid not null,
  method_id uuid not null,
  amount numeric(20, 2) not null,
  unique (tenant_id, id),
  foreign key (tenant_id, order_id) references pos_orders (tenant_id, id) on delete cascade,
  foreign key (tenant_id, method_id) references pos_payment_methods (tenant_id, id)
);
create index pos_payments_order_idx on pos_payments (order_id);

create table pos_cash_moves (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null default nullif(current_setting('app.tenant_id', true), '')::uuid references tenants(id) on delete cascade,
  session_id uuid not null,
  kind text not null check (kind in ('in', 'out')),
  amount numeric(20, 2) not null check (amount > 0),
  reason text not null check (char_length(reason) between 1 and 300),
  account_id uuid,
  user_id uuid,
  created_at timestamptz not null default now(),
  unique (tenant_id, id),
  foreign key (tenant_id, session_id) references pos_sessions (tenant_id, id) on delete cascade,
  foreign key (tenant_id, account_id) references accounts (tenant_id, id)
);

do $$
declare t text;
begin
  foreach t in array array['pos_configs', 'pos_payment_methods', 'pos_sessions', 'pos_orders', 'pos_order_lines',
    'pos_payments', 'pos_cash_moves'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format(
      'create policy tenant_isolation on %I using (tenant_id = nullif(current_setting(''app.tenant_id'', true), '''')::uuid) with check (tenant_id = nullif(current_setting(''app.tenant_id'', true), '''')::uuid)',
      t);
    execute format('grant select, insert, update, delete on %I to app_user', t);
  end loop;
end $$;
