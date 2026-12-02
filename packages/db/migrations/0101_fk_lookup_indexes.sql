-- Indeks untuk kolom rujukan yang sering dicari per dokumen (panel "Dokumen terkait", daftar per kontak/produk,
-- penelusuran retur & sumber). Tanpa indeks ini kueri berubah jadi pemindaian tabel penuh saat data membesar.
-- Kolom yang jarang terisi memakai indeks parsial agar ringan.

create index if not exists account_moves_partner_idx on account_moves (partner_id) where partner_id is not null;
create index if not exists account_move_lines_partner_idx on account_move_lines (partner_id) where partner_id is not null;
create index if not exists account_move_lines_product_idx on account_move_lines (product_id) where product_id is not null;
create index if not exists payments_partner_idx on payments (partner_id);

create index if not exists sale_orders_partner_idx on sale_orders (partner_id);
create index if not exists sale_orders_lead_idx on sale_orders (lead_id) where lead_id is not null;
create index if not exists sale_orders_user_idx on sale_orders (user_id) where user_id is not null;
create index if not exists sale_order_lines_product_idx on sale_order_lines (product_id) where product_id is not null;
create index if not exists purchase_orders_partner_idx on purchase_orders (partner_id);
create index if not exists purchase_order_lines_product_idx on purchase_order_lines (product_id) where product_id is not null;

create index if not exists stock_pickings_partner_idx on stock_pickings (partner_id) where partner_id is not null;
create index if not exists stock_pickings_return_of_idx on stock_pickings (return_of_id) where return_of_id is not null;
create index if not exists stock_pickings_backorder_of_idx on stock_pickings (backorder_of_id) where backorder_of_id is not null;
create index if not exists stock_moves_location_idx on stock_moves (location_id);
create index if not exists stock_moves_location_dest_idx on stock_moves (location_dest_id);
create index if not exists stock_moves_production_order_idx on stock_moves (production_order_id) where production_order_id is not null;
create index if not exists stock_moves_origin_return_idx on stock_moves (origin_return_move_id) where origin_return_move_id is not null;
create index if not exists stock_quants_product_idx on stock_quants (product_id);
create index if not exists stock_quants_lot_idx on stock_quants (lot_id) where lot_id is not null;

create index if not exists crm_leads_partner_idx on crm_leads (partner_id) where partner_id is not null;
create index if not exists crm_leads_contact_idx on crm_leads (contact_id) where contact_id is not null;
create index if not exists crm_leads_user_idx on crm_leads (user_id) where user_id is not null;
create index if not exists support_tickets_contact_idx on support_tickets (contact_id) where contact_id is not null;
create index if not exists support_tickets_lead_idx on support_tickets (lead_id) where lead_id is not null;
create index if not exists support_tickets_user_idx on support_tickets (user_id) where user_id is not null;

create index if not exists expense_claims_payslip_idx on expense_claims (payslip_id) where payslip_id is not null;
create index if not exists input_tax_invoices_move_idx on input_tax_invoices (move_id) where move_id is not null;
create index if not exists quality_checks_picking_idx on quality_checks (picking_id) where picking_id is not null;
create index if not exists quality_checks_production_order_idx on quality_checks (production_order_id) where production_order_id is not null;

create index if not exists employees_department_idx on employees (department_id) where department_id is not null;
create index if not exists employees_manager_idx on employees (manager_id) where manager_id is not null;
create index if not exists employees_user_idx on employees (user_id) where user_id is not null;
create index if not exists payslips_contract_idx on payslips (contract_id) where contract_id is not null;
create index if not exists timesheets_task_idx on timesheets (task_id) where task_id is not null;

create index if not exists pos_orders_refund_of_idx on pos_orders (refund_of_id) where refund_of_id is not null;
create index if not exists pos_order_lines_product_idx on pos_order_lines (product_id);
create index if not exists pos_order_lines_refund_line_idx on pos_order_lines (refund_line_id) where refund_line_id is not null;
create index if not exists assets_disposal_invoice_idx on assets (disposal_invoice_id) where disposal_invoice_id is not null;
create index if not exists purchase_orders_dropship_so_idx on purchase_orders (dropship_sale_order_id) where dropship_sale_order_id is not null;
