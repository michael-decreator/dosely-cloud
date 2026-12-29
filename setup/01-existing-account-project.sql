-- EXISTING STAGING PROJECT with account migrations 001-005 already applied, no cloud business schema. No data is deleted.
BEGIN;
DO $$ BEGIN IF to_regnamespace('dosely_data') IS NOT NULL OR to_regrole('dosely_backend') IS NOT NULL THEN RAISE EXCEPTION 'Cloud schema already exists. Do not repeat the installer.'; END IF; END $$;
-- 006_private_business_schema.sql
-- Phase 20 foundation: private cloud business schema.
-- Generated from Phase 19 migration metadata, without any pharmacy records.
-- This migration is additive; it does not alter existing public account tables.

CREATE SCHEMA dosely_data;
REVOKE ALL ON SCHEMA dosely_data FROM PUBLIC, anon, authenticated;
SET LOCAL search_path = dosely_data, pg_catalog;

-- All monetary values remain integer minor units; no floating point money.
-- Retain UTC ISO string timestamps in this first port for existing date semantics.


CREATE TABLE workspaces (
    id TEXT PRIMARY KEY NOT NULL,
    name TEXT NOT NULL,
    email TEXT,
    phone TEXT,
    address TEXT,
    created_at TEXT NOT NULL DEFAULT (to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')),
    updated_at TEXT NOT NULL DEFAULT (to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
);

CREATE TABLE users (
    id TEXT PRIMARY KEY NOT NULL,
    full_name TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE,
    phone TEXT,
    created_at TEXT NOT NULL DEFAULT (to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')),
    updated_at TEXT NOT NULL DEFAULT (to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
);

CREATE TABLE memberships (
    id TEXT PRIMARY KEY NOT NULL,
    workspace_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    employee_id TEXT NOT NULL,

    role TEXT NOT NULL
        CHECK (role IN ('owner', 'manager', 'staff')),

    status TEXT NOT NULL DEFAULT 'active'
        CHECK (status IN (
            'pending',
            'active',
            'suspended',
            'deactivated'
        )),

    created_at TEXT NOT NULL DEFAULT (to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')),
    updated_at TEXT NOT NULL DEFAULT (to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')),

    FOREIGN KEY (workspace_id)
        REFERENCES workspaces(id),

    FOREIGN KEY (user_id)
        REFERENCES users(id),

    UNIQUE (workspace_id, user_id),
    UNIQUE (workspace_id, employee_id)
);

CREATE TABLE workspace_settings (
    workspace_id TEXT PRIMARY KEY NOT NULL,

    currency TEXT NOT NULL DEFAULT 'GHS',

    timezone TEXT NOT NULL DEFAULT 'Africa/Accra',

    expiry_warning_days BIGINT NOT NULL DEFAULT 30
        CHECK (expiry_warning_days > 0),

    updated_at TEXT NOT NULL DEFAULT (to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')),

    FOREIGN KEY (workspace_id)
        REFERENCES workspaces(id)
);

CREATE TABLE catalogue_categories (
 id TEXT PRIMARY KEY,
 workspace_id TEXT NOT NULL REFERENCES workspaces(id),
 name TEXT NOT NULL CHECK(length(trim(name)) BETWEEN 2 AND 80),
 archived BIGINT NOT NULL DEFAULT 0 CHECK(archived IN (0,1)),
 version BIGINT NOT NULL DEFAULT 1, deleted BIGINT NOT NULL DEFAULT 0 CHECK(deleted IN (0,1)),
 UNIQUE(workspace_id,id), UNIQUE(workspace_id,name)
);

CREATE TABLE catalogue_products (
 id TEXT PRIMARY KEY,
 workspace_id TEXT NOT NULL REFERENCES workspaces(id),
 category_id TEXT NOT NULL,
 name TEXT NOT NULL CHECK(length(trim(name)) BETWEEN 2 AND 120),
 version BIGINT NOT NULL DEFAULT 1, deleted BIGINT NOT NULL DEFAULT 0 CHECK(deleted IN (0,1)),
 UNIQUE(workspace_id,id), UNIQUE(workspace_id,name),
 FOREIGN KEY(workspace_id,category_id) REFERENCES catalogue_categories(workspace_id,id)
);

CREATE TABLE catalogue_items (
 id TEXT PRIMARY KEY,
 workspace_id TEXT NOT NULL REFERENCES workspaces(id),
 product_id TEXT NOT NULL,
 variant TEXT NOT NULL DEFAULT '' CHECK(length(variant)<=80),
 sku TEXT NOT NULL CHECK(length(sku) BETWEEN 1 AND 64),
 cost_minor BIGINT NOT NULL CHECK(cost_minor BETWEEN 0 AND 100000000),
 markup_bps BIGINT NOT NULL CHECK(markup_bps BETWEEN 0 AND 100000),
 low_stock_threshold BIGINT NOT NULL CHECK(low_stock_threshold BETWEEN 0 AND 1000000),
 archived BIGINT NOT NULL DEFAULT 0 CHECK(archived IN (0,1)),
 version BIGINT NOT NULL DEFAULT 1,
 created_at TEXT NOT NULL DEFAULT (to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')),
 updated_at TEXT NOT NULL DEFAULT (to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')), pricing_mode TEXT NOT NULL DEFAULT 'manual' CHECK(pricing_mode IN ('auto','manual')), manual_price_minor BIGINT CHECK(manual_price_minor BETWEEN 0 AND 1100000000), price_minor BIGINT GENERATED ALWAYS AS (
 CASE WHEN pricing_mode='manual' THEN manual_price_minor
 ELSE ((cost_minor*(10000+markup_bps)+999999)/1000000)*100 END
) STORED, deleted BIGINT NOT NULL DEFAULT 0 CHECK(deleted IN (0,1)), expiry_policy TEXT NOT NULL DEFAULT 'unclassified'
 CHECK(expiry_policy IN ('unclassified','dated','none')),
 UNIQUE(workspace_id,id), UNIQUE(workspace_id,sku), UNIQUE(workspace_id,product_id,variant),
 FOREIGN KEY(workspace_id,product_id) REFERENCES catalogue_products(workspace_id,id)
,
 CHECK ((pricing_mode='manual' AND manual_price_minor IS NOT NULL)
 OR (pricing_mode='auto' AND manual_price_minor IS NULL))
);

CREATE TABLE catalogue_preferences (
 workspace_id TEXT PRIMARY KEY REFERENCES workspaces(id),
 default_markup_bps BIGINT NOT NULL CHECK(default_markup_bps BETWEEN 0 AND 100000),
 version BIGINT NOT NULL DEFAULT 1
);

CREATE TABLE catalogue_audit (
 id TEXT PRIMARY KEY,
 workspace_id TEXT NOT NULL REFERENCES workspaces(id),
 actor_user_id TEXT NOT NULL REFERENCES users(id),
 actor_membership_id TEXT NOT NULL REFERENCES memberships(id),
 actor_name TEXT NOT NULL, actor_employee_id TEXT NOT NULL, actor_role TEXT NOT NULL,
 entity_type TEXT NOT NULL CHECK(entity_type IN ('category','product','item','settings','stock')),
 entity_id TEXT NOT NULL, action TEXT NOT NULL, reason TEXT NOT NULL CHECK(length(trim(reason))>=3),
 before_json TEXT, after_json TEXT, created_at TEXT NOT NULL
,
 rowid BIGINT GENERATED ALWAYS AS IDENTITY UNIQUE
);

CREATE TABLE business_sales (
 id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id),
 request_id TEXT NOT NULL, request_hash TEXT NOT NULL, invoice TEXT NOT NULL UNIQUE,
 actor_membership_id TEXT NOT NULL REFERENCES memberships(id), actor_name TEXT NOT NULL, actor_employee_id TEXT NOT NULL,
 customer TEXT NOT NULL, payment TEXT NOT NULL CHECK(payment IN ('Cash','Mobile money','Card','Other')),
 currency TEXT NOT NULL, subtotal_minor BIGINT NOT NULL CHECK(subtotal_minor>=0),
 discount_minor BIGINT NOT NULL CHECK(discount_minor>=0 AND discount_minor<=subtotal_minor),
 total_minor BIGINT NOT NULL CHECK(total_minor=subtotal_minor-discount_minor),
 cost_minor BIGINT CHECK(cost_minor>=0), created_at TEXT NOT NULL, cash_received_minor BIGINT
 CHECK(cash_received_minor IS NULL OR (cash_received_minor BETWEEN 0 AND 100000000000)), change_minor BIGINT
 CHECK(change_minor IS NULL OR (change_minor BETWEEN 0 AND 100000000000)),
 UNIQUE(workspace_id,request_id), UNIQUE(workspace_id,id)
);

CREATE TABLE business_sale_lines (
 id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, sale_id TEXT NOT NULL, item_id TEXT NOT NULL,
 name TEXT NOT NULL, sku TEXT NOT NULL, quantity BIGINT NOT NULL CHECK(quantity>0),
 unit_price_minor BIGINT NOT NULL CHECK(unit_price_minor>=0), cost_minor BIGINT CHECK(cost_minor>=0),
 FOREIGN KEY(workspace_id,sale_id) REFERENCES business_sales(workspace_id,id),
 FOREIGN KEY(workspace_id,item_id) REFERENCES catalogue_items(workspace_id,id)
,
 rowid BIGINT GENERATED ALWAYS AS IDENTITY UNIQUE
);

CREATE TABLE business_expenses (
 id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id), actor_membership_id TEXT NOT NULL REFERENCES memberships(id),
 actor_name TEXT NOT NULL, actor_employee_id TEXT NOT NULL, category TEXT NOT NULL, description TEXT NOT NULL,
 amount_minor BIGINT NOT NULL CHECK(amount_minor>0), expense_date TEXT NOT NULL, created_at TEXT NOT NULL
);

CREATE TABLE business_refunds (
 id TEXT PRIMARY KEY,
 workspace_id TEXT NOT NULL,
 sale_id TEXT NOT NULL,
 actor_membership_id TEXT NOT NULL REFERENCES memberships(id),
 actor_name TEXT NOT NULL,
 actor_employee_id TEXT NOT NULL,
 reason TEXT NOT NULL CHECK(length(trim(reason))>=3),
 created_at TEXT NOT NULL, stock_returned BIGINT NOT NULL DEFAULT 0 CHECK(stock_returned IN (0,1)),
 UNIQUE(workspace_id,sale_id),
 FOREIGN KEY(workspace_id,sale_id) REFERENCES business_sales(workspace_id,id)
);

CREATE TABLE business_cash_counts (
 id TEXT PRIMARY KEY,
 workspace_id TEXT NOT NULL REFERENCES workspaces(id),
 business_day TEXT NOT NULL,
 actor_membership_id TEXT NOT NULL REFERENCES memberships(id),
 actor_name TEXT NOT NULL,
 actor_employee_id TEXT NOT NULL,
 opening_minor BIGINT NOT NULL CHECK(opening_minor>=0),
 cash_sales_minor BIGINT NOT NULL CHECK(cash_sales_minor>=0),
 cash_refunds_minor BIGINT NOT NULL CHECK(cash_refunds_minor>=0),
 other_in_minor BIGINT NOT NULL CHECK(other_in_minor>=0),
 other_out_minor BIGINT NOT NULL CHECK(other_out_minor>=0),
 counted_minor BIGINT NOT NULL CHECK(counted_minor>=0),
 notes TEXT NOT NULL,
 created_at TEXT NOT NULL
,
 rowid BIGINT GENERATED ALWAYS AS IDENTITY UNIQUE
);

CREATE TABLE procurement_suppliers (
 id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id),
 name TEXT NOT NULL, phone TEXT NOT NULL DEFAULT '', email TEXT NOT NULL DEFAULT '',
 address TEXT NOT NULL DEFAULT '', notes TEXT NOT NULL DEFAULT '',
 archived BIGINT NOT NULL DEFAULT 0 CHECK(archived IN(0,1)), version BIGINT NOT NULL DEFAULT 0,
 created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
 UNIQUE(workspace_id,id), UNIQUE(workspace_id,name)
);

CREATE TABLE catalogue_batches (
 id TEXT PRIMARY KEY,
 workspace_id TEXT NOT NULL REFERENCES workspaces(id),
 item_id TEXT NOT NULL,
 lot_number TEXT,
 shelf_location TEXT NOT NULL DEFAULT '',
 expiry_kind TEXT NOT NULL CHECK(expiry_kind IN ('unknown','dated','none')),
 expiry_date TEXT,
 quantity BIGINT NOT NULL CHECK(quantity BETWEEN 0 AND 100000000),
 received_quantity BIGINT NOT NULL CHECK(received_quantity BETWEEN 0 AND 100000000),
 unit_cost_minor BIGINT CHECK(unit_cost_minor BETWEEN 0 AND 100000000),
 created_at TEXT NOT NULL, supplier_id TEXT REFERENCES procurement_suppliers(id), supplier_name TEXT,
 UNIQUE(workspace_id,id),
 FOREIGN KEY(workspace_id,item_id) REFERENCES catalogue_items(workspace_id,id),
 CHECK((expiry_kind='dated' AND expiry_date IS NOT NULL AND length(expiry_date)=10 AND lot_number IS NOT NULL AND length(trim(lot_number))>0)
 OR (expiry_kind IN ('unknown','none') AND expiry_date IS NULL))
,
 rowid BIGINT GENERATED ALWAYS AS IDENTITY UNIQUE
);

CREATE TABLE catalogue_stock_movements (
 id TEXT PRIMARY KEY,
 workspace_id TEXT NOT NULL REFERENCES workspaces(id),
 item_id TEXT NOT NULL,
 kind TEXT NOT NULL CHECK(kind IN ('opening','receipt','adjustment')),
 delta BIGINT NOT NULL CHECK(delta BETWEEN -100000000 AND 100000000),
 unit_cost_minor BIGINT CHECK(unit_cost_minor BETWEEN 0 AND 100000000),
 actor_membership_id TEXT NOT NULL REFERENCES memberships(id),
 reason TEXT NOT NULL CHECK(length(trim(reason))>=3),
 created_at TEXT NOT NULL, batch_id TEXT REFERENCES catalogue_batches(id),
 FOREIGN KEY(workspace_id,item_id) REFERENCES catalogue_items(workspace_id,id),
 CHECK((kind='opening' AND delta>=0 AND unit_cost_minor IS NOT NULL) OR
       (kind='receipt' AND delta>0 AND unit_cost_minor IS NOT NULL) OR
       (kind='adjustment' AND delta<>0 AND unit_cost_minor IS NULL))
);

CREATE TABLE business_sale_picks (
 id TEXT PRIMARY KEY, line_id TEXT NOT NULL REFERENCES business_sale_lines(id), stock_id TEXT NOT NULL REFERENCES catalogue_batches(id),
 expiry_date TEXT, quantity BIGINT NOT NULL CHECK(quantity>0), unit_cost_minor BIGINT
,
 rowid BIGINT GENERATED ALWAYS AS IDENTITY UNIQUE
);

CREATE TABLE procurement_invoices (
 id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id),
 supplier_id TEXT NOT NULL, supplier_name TEXT NOT NULL, reference TEXT NOT NULL,
 request_id TEXT NOT NULL, request_hash TEXT NOT NULL, invoice_date TEXT NOT NULL,
 due_date TEXT, notes TEXT NOT NULL, currency TEXT NOT NULL,
 total_minor BIGINT NOT NULL CHECK(total_minor>=0),
 actor_membership_id TEXT NOT NULL REFERENCES memberships(id), actor_name TEXT NOT NULL,
 actor_employee_id TEXT NOT NULL, created_at TEXT NOT NULL,
 UNIQUE(workspace_id,id), UNIQUE(workspace_id,request_id), UNIQUE(workspace_id,supplier_id,reference),
 FOREIGN KEY(workspace_id,supplier_id) REFERENCES procurement_suppliers(workspace_id,id)
);

CREATE TABLE procurement_lines (
 id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, invoice_id TEXT NOT NULL, item_id TEXT NOT NULL,
 batch_id TEXT NOT NULL, item_name TEXT NOT NULL, sku TEXT NOT NULL, quantity BIGINT NOT NULL CHECK(quantity>0),
 expiry_kind TEXT NOT NULL CHECK(expiry_kind IN('dated','none')), expiry_date TEXT,
 unit_cost_minor BIGINT NOT NULL CHECK(unit_cost_minor>=0),
 FOREIGN KEY(workspace_id,invoice_id) REFERENCES procurement_invoices(workspace_id,id),
 FOREIGN KEY(workspace_id,item_id) REFERENCES catalogue_items(workspace_id,id),
 FOREIGN KEY(workspace_id,batch_id) REFERENCES catalogue_batches(workspace_id,id),
 UNIQUE(batch_id)
,
 rowid BIGINT GENERATED ALWAYS AS IDENTITY UNIQUE
);

CREATE TABLE procurement_payments (
 id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, invoice_id TEXT NOT NULL,
 request_id TEXT NOT NULL, request_hash TEXT NOT NULL, amount_minor BIGINT NOT NULL CHECK(amount_minor>0),
 payment_method TEXT NOT NULL CHECK(payment_method IN('Cash','Mobile money','Card','Bank transfer','Other')),
 payment_date TEXT NOT NULL, reference TEXT NOT NULL, notes TEXT NOT NULL,
 actor_membership_id TEXT NOT NULL REFERENCES memberships(id), actor_name TEXT NOT NULL,
 actor_employee_id TEXT NOT NULL, created_at TEXT NOT NULL,
 FOREIGN KEY(workspace_id,invoice_id) REFERENCES procurement_invoices(workspace_id,id), UNIQUE(workspace_id,request_id)
,
 rowid BIGINT GENERATED ALWAYS AS IDENTITY UNIQUE
);

CREATE TABLE procurement_supplier_events (
 id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, supplier_id TEXT NOT NULL,
 actor_membership_id TEXT NOT NULL REFERENCES memberships(id), actor_name TEXT NOT NULL, actor_employee_id TEXT NOT NULL,
 action TEXT NOT NULL, reason TEXT NOT NULL, before_json TEXT, after_json TEXT NOT NULL, created_at TEXT NOT NULL,
 FOREIGN KEY(workspace_id,supplier_id) REFERENCES procurement_suppliers(workspace_id,id)
,
 rowid BIGINT GENERATED ALWAYS AS IDENTITY UNIQUE
);

CREATE TABLE supplier_spending (
 id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id),
 supplier_id TEXT NOT NULL, supplier_name TEXT NOT NULL,
 request_id TEXT NOT NULL, request_hash TEXT NOT NULL,
 amount_minor BIGINT NOT NULL CHECK(amount_minor>0),
 expense_date TEXT NOT NULL, notes TEXT NOT NULL DEFAULT '',
 actor_membership_id TEXT NOT NULL REFERENCES memberships(id),
 actor_name TEXT NOT NULL, actor_employee_id TEXT NOT NULL, created_at TEXT NOT NULL,
 UNIQUE(workspace_id,request_id),
 FOREIGN KEY(workspace_id,supplier_id) REFERENCES procurement_suppliers(workspace_id,id)
);

CREATE TABLE workspace_revision (
 workspace_id TEXT PRIMARY KEY REFERENCES workspaces(id),
 revision BIGINT NOT NULL DEFAULT 0 CHECK(revision>=0)
);

CREATE TABLE employee_permissions (
 workspace_id TEXT NOT NULL REFERENCES workspaces(id),
 membership_id TEXT NOT NULL REFERENCES memberships(id),
 denied_json TEXT NOT NULL CHECK(jsonb_typeof(denied_json::jsonb) = 'array'),
 version BIGINT NOT NULL CHECK(version>=1),
 updated_at TEXT NOT NULL,
 PRIMARY KEY(workspace_id,membership_id)
);

CREATE TABLE security_events (
 id TEXT PRIMARY KEY,
 workspace_id TEXT NOT NULL REFERENCES workspaces(id),
 actor_membership_id TEXT NOT NULL REFERENCES memberships(id),
 actor_name TEXT NOT NULL, actor_employee_id TEXT NOT NULL,
 event_type TEXT NOT NULL CHECK(event_type IN ('permission_changed','access_denied')),
 subject TEXT NOT NULL, details TEXT NOT NULL, created_at TEXT NOT NULL
,
 rowid BIGINT GENERATED ALWAYS AS IDENTITY UNIQUE
);

CREATE TABLE expense_request_refs (
 workspace_id TEXT NOT NULL REFERENCES workspaces(id),
 request_id TEXT NOT NULL, request_hash TEXT NOT NULL,
 expense_id TEXT NOT NULL REFERENCES business_expenses(id),
 PRIMARY KEY(workspace_id,request_id)
);

CREATE TABLE business_customers (
 id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id),
 code TEXT NOT NULL, name TEXT NOT NULL, phone TEXT NOT NULL DEFAULT '',
 archived BIGINT NOT NULL DEFAULT 0 CHECK(archived IN (0,1)),
 version BIGINT NOT NULL DEFAULT 1 CHECK(version>=1), created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
 UNIQUE(workspace_id,id), UNIQUE(workspace_id,code)
);

CREATE TABLE customer_sale_links (
 workspace_id TEXT NOT NULL, sale_id TEXT NOT NULL, customer_id TEXT NOT NULL, created_at TEXT NOT NULL,
 PRIMARY KEY(workspace_id,sale_id),
 FOREIGN KEY(workspace_id,sale_id) REFERENCES business_sales(workspace_id,id),
 FOREIGN KEY(workspace_id,customer_id) REFERENCES business_customers(workspace_id,id)
);

CREATE TABLE catalogue_barcodes (
 workspace_id TEXT NOT NULL, item_id TEXT NOT NULL, barcode TEXT,
 version BIGINT NOT NULL CHECK(version>=1), updated_at TEXT NOT NULL,
 PRIMARY KEY(workspace_id,item_id), UNIQUE(workspace_id,barcode),
 FOREIGN KEY(workspace_id,item_id) REFERENCES catalogue_items(workspace_id,id)
);

CREATE TABLE operations_events (
 id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id),
 actor_membership_id TEXT NOT NULL REFERENCES memberships(id), actor_name TEXT NOT NULL, actor_employee_id TEXT NOT NULL,
 entity_type TEXT NOT NULL CHECK(entity_type IN ('customer','barcode')), entity_id TEXT NOT NULL,
 action TEXT NOT NULL, reason TEXT NOT NULL, created_at TEXT NOT NULL
,
 rowid BIGINT GENERATED ALWAYS AS IDENTITY UNIQUE
);

CREATE TABLE email_report_settings (
 workspace_id TEXT NOT NULL REFERENCES workspaces(id),
 membership_id TEXT NOT NULL REFERENCES memberships(id),
 email TEXT NOT NULL,
 active BIGINT NOT NULL CHECK(active IN (0,1)),
 daily_enabled BIGINT NOT NULL CHECK(daily_enabled IN (0,1)),
 weekly_enabled BIGINT NOT NULL CHECK(weekly_enabled IN (0,1)),
 daily_time TEXT NOT NULL, weekly_time TEXT NOT NULL,
 weekly_day BIGINT NOT NULL CHECK(weekly_day BETWEEN 0 AND 6),
 daily_next TEXT, weekly_next TEXT,
 version BIGINT NOT NULL CHECK(version>=1),
 updated_at TEXT NOT NULL,
 PRIMARY KEY(workspace_id,membership_id)
);

CREATE TABLE email_report_jobs (
 id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id),
 membership_id TEXT NOT NULL REFERENCES memberships(id),
 email TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('daily','weekly','test','manual_daily','manual_weekly')),
 period_start TEXT NOT NULL, period_end TEXT NOT NULL,
 scheduled_for TEXT NOT NULL,
 status TEXT NOT NULL CHECK(status IN ('pending','sending','accepted','failed','review','cancelled')),
 attempts BIGINT NOT NULL DEFAULT 0,
 first_attempt_at TEXT, next_attempt_at TEXT NOT NULL,
 provider_id TEXT, error TEXT, payload_json TEXT,
 created_at TEXT NOT NULL, updated_at TEXT NOT NULL
,
 rowid BIGINT GENERATED ALWAYS AS IDENTITY UNIQUE
);

CREATE UNIQUE INDEX one_active_workspace_per_user
ON memberships(user_id)
WHERE status = 'active';

CREATE INDEX catalogue_items_product ON catalogue_items(workspace_id,product_id);

CREATE INDEX catalogue_audit_workspace ON catalogue_audit(workspace_id,created_at DESC);

CREATE UNIQUE INDEX catalogue_one_opening ON catalogue_stock_movements(workspace_id,item_id) WHERE kind='opening';

CREATE INDEX catalogue_movements_item ON catalogue_stock_movements(workspace_id,item_id);

CREATE INDEX catalogue_batch_item ON catalogue_batches(workspace_id,item_id,expiry_date,created_at);

CREATE INDEX business_sales_period ON business_sales(workspace_id,created_at);

CREATE INDEX business_expenses_period ON business_expenses(workspace_id,expense_date);

CREATE INDEX business_refunds_period ON business_refunds(workspace_id,created_at);

CREATE INDEX business_cash_counts_day ON business_cash_counts(workspace_id,business_day,created_at);

CREATE INDEX procurement_invoice_date ON procurement_invoices(workspace_id,invoice_date);

CREATE INDEX procurement_lines_invoice ON procurement_lines(workspace_id,invoice_id);

CREATE INDEX procurement_payment_invoice ON procurement_payments(workspace_id,invoice_id);

CREATE INDEX procurement_event_supplier ON procurement_supplier_events(workspace_id,supplier_id,created_at);

CREATE INDEX supplier_spending_period ON supplier_spending(workspace_id,expense_date);

CREATE INDEX supplier_spending_supplier ON supplier_spending(workspace_id,supplier_id);

CREATE INDEX security_events_workspace ON security_events(workspace_id,created_at);

CREATE INDEX customers_name ON business_customers(workspace_id,name);

CREATE INDEX customer_sales_history ON customer_sale_links(workspace_id,customer_id,created_at);

CREATE INDEX operations_events_scope ON operations_events(workspace_id,entity_type,entity_id,created_at);

CREATE INDEX email_reports_due ON email_report_jobs(status,next_attempt_at);

CREATE INDEX email_reports_history ON email_report_jobs(workspace_id,membership_id,created_at DESC);

CREATE VIEW all_supplier_spending AS
 SELECT id,workspace_id,supplier_id,supplier_name,amount_minor,expense_date,notes,actor_membership_id,actor_name,actor_employee_id,created_at,'direct' AS source FROM supplier_spending
 UNION ALL
 SELECT p.id,p.workspace_id,i.supplier_id,i.supplier_name,p.amount_minor,p.payment_date,'Invoice '||i.reference,p.actor_membership_id,p.actor_name,p.actor_employee_id,p.created_at,'invoice' FROM procurement_payments p JOIN procurement_invoices i ON i.workspace_id=p.workspace_id AND i.id=p.invoice_id;

CREATE VIEW all_business_expenses AS
 SELECT id,workspace_id,actor_membership_id,actor_name,actor_employee_id,category,description,amount_minor,expense_date,created_at,'operating' AS source FROM business_expenses
 UNION ALL
 SELECT id,workspace_id,actor_membership_id,actor_name,actor_employee_id,'Supplier purchase',supplier_name||CASE WHEN notes<>'' THEN ' · '||notes ELSE '' END,amount_minor,expense_date,created_at,'inventory' FROM all_supplier_spending;

CREATE UNIQUE INDEX users_ci_email ON users (lower(email COLLATE "C"));

CREATE UNIQUE INDEX catalogue_categories_ci_name ON catalogue_categories (workspace_id, lower(name COLLATE "C"));

CREATE UNIQUE INDEX catalogue_products_ci_name ON catalogue_products (workspace_id, lower(name COLLATE "C"));

CREATE UNIQUE INDEX catalogue_items_ci_sku ON catalogue_items (workspace_id, lower(sku COLLATE "C"));

CREATE UNIQUE INDEX catalogue_items_ci_variant ON catalogue_items (workspace_id, product_id, lower(variant COLLATE "C"));

CREATE UNIQUE INDEX procurement_suppliers_ci_name ON procurement_suppliers (workspace_id, lower(name COLLATE "C"));

CREATE UNIQUE INDEX procurement_invoices_ci_reference ON procurement_invoices (workspace_id, supplier_id, lower(reference COLLATE "C"));

CREATE UNIQUE INDEX business_customers_ci_code ON business_customers (workspace_id, lower(code COLLATE "C"));

CREATE UNIQUE INDEX catalogue_barcodes_ci_barcode ON catalogue_barcodes (workspace_id, lower(barcode COLLATE "C"));

CREATE UNIQUE INDEX only_one_pharmacy ON workspaces ((true));

CREATE FUNCTION reject_history_change() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN RAISE EXCEPTION 'Business history is append only' USING ERRCODE='23514'; END; $$;
CREATE FUNCTION check_cash_checkout() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
 IF NEW.customer<>'' OR NEW.discount_minor<>0
 OR (NEW.payment='Cash' AND (NEW.cash_received_minor IS NULL OR NEW.change_minor IS NULL
 OR NEW.cash_received_minor<NEW.total_minor OR NEW.change_minor<>NEW.cash_received_minor-NEW.total_minor))
 OR (NEW.payment<>'Cash' AND (NEW.cash_received_minor IS NOT NULL OR NEW.change_minor IS NOT NULL))
 THEN RAISE EXCEPTION 'Invalid cash checkout' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END; $$;
CREATE TRIGGER business_cash_checkout_guard BEFORE INSERT ON business_sales FOR EACH ROW EXECUTE FUNCTION check_cash_checkout();
CREATE FUNCTION bump_revision() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE w text; BEGIN
 IF TG_OP='DELETE' THEN w:=OLD.workspace_id; ELSE w:=NEW.workspace_id; END IF;
 INSERT INTO dosely_data.workspace_revision(workspace_id,revision) VALUES(w,1)
 ON CONFLICT(workspace_id) DO UPDATE SET revision=dosely_data.workspace_revision.revision+1;
 RETURN NULL;
END; $$;


CREATE TRIGGER catalogue_audit_append_only BEFORE UPDATE OR DELETE ON catalogue_audit FOR EACH ROW EXECUTE FUNCTION reject_history_change();

CREATE TRIGGER catalogue_audit_no_truncate BEFORE TRUNCATE ON catalogue_audit FOR EACH STATEMENT EXECUTE FUNCTION reject_history_change();

CREATE TRIGGER catalogue_stock_movements_append_only BEFORE UPDATE OR DELETE ON catalogue_stock_movements FOR EACH ROW EXECUTE FUNCTION reject_history_change();

CREATE TRIGGER catalogue_stock_movements_no_truncate BEFORE TRUNCATE ON catalogue_stock_movements FOR EACH STATEMENT EXECUTE FUNCTION reject_history_change();

CREATE TRIGGER business_sales_append_only BEFORE UPDATE OR DELETE ON business_sales FOR EACH ROW EXECUTE FUNCTION reject_history_change();

CREATE TRIGGER business_sales_no_truncate BEFORE TRUNCATE ON business_sales FOR EACH STATEMENT EXECUTE FUNCTION reject_history_change();

CREATE TRIGGER business_sale_lines_append_only BEFORE UPDATE OR DELETE ON business_sale_lines FOR EACH ROW EXECUTE FUNCTION reject_history_change();

CREATE TRIGGER business_sale_lines_no_truncate BEFORE TRUNCATE ON business_sale_lines FOR EACH STATEMENT EXECUTE FUNCTION reject_history_change();

CREATE TRIGGER business_sale_picks_append_only BEFORE UPDATE OR DELETE ON business_sale_picks FOR EACH ROW EXECUTE FUNCTION reject_history_change();

CREATE TRIGGER business_sale_picks_no_truncate BEFORE TRUNCATE ON business_sale_picks FOR EACH STATEMENT EXECUTE FUNCTION reject_history_change();

CREATE TRIGGER business_expenses_append_only BEFORE UPDATE OR DELETE ON business_expenses FOR EACH ROW EXECUTE FUNCTION reject_history_change();

CREATE TRIGGER business_expenses_no_truncate BEFORE TRUNCATE ON business_expenses FOR EACH STATEMENT EXECUTE FUNCTION reject_history_change();

CREATE TRIGGER business_refunds_append_only BEFORE UPDATE OR DELETE ON business_refunds FOR EACH ROW EXECUTE FUNCTION reject_history_change();

CREATE TRIGGER business_refunds_no_truncate BEFORE TRUNCATE ON business_refunds FOR EACH STATEMENT EXECUTE FUNCTION reject_history_change();

CREATE TRIGGER business_cash_counts_append_only BEFORE UPDATE OR DELETE ON business_cash_counts FOR EACH ROW EXECUTE FUNCTION reject_history_change();

CREATE TRIGGER business_cash_counts_no_truncate BEFORE TRUNCATE ON business_cash_counts FOR EACH STATEMENT EXECUTE FUNCTION reject_history_change();

CREATE TRIGGER procurement_invoices_append_only BEFORE UPDATE OR DELETE ON procurement_invoices FOR EACH ROW EXECUTE FUNCTION reject_history_change();

CREATE TRIGGER procurement_invoices_no_truncate BEFORE TRUNCATE ON procurement_invoices FOR EACH STATEMENT EXECUTE FUNCTION reject_history_change();

CREATE TRIGGER procurement_lines_append_only BEFORE UPDATE OR DELETE ON procurement_lines FOR EACH ROW EXECUTE FUNCTION reject_history_change();

CREATE TRIGGER procurement_lines_no_truncate BEFORE TRUNCATE ON procurement_lines FOR EACH STATEMENT EXECUTE FUNCTION reject_history_change();

CREATE TRIGGER procurement_payments_append_only BEFORE UPDATE OR DELETE ON procurement_payments FOR EACH ROW EXECUTE FUNCTION reject_history_change();

CREATE TRIGGER procurement_payments_no_truncate BEFORE TRUNCATE ON procurement_payments FOR EACH STATEMENT EXECUTE FUNCTION reject_history_change();

CREATE TRIGGER procurement_supplier_events_append_only BEFORE UPDATE OR DELETE ON procurement_supplier_events FOR EACH ROW EXECUTE FUNCTION reject_history_change();

CREATE TRIGGER procurement_supplier_events_no_truncate BEFORE TRUNCATE ON procurement_supplier_events FOR EACH STATEMENT EXECUTE FUNCTION reject_history_change();

CREATE TRIGGER supplier_spending_append_only BEFORE UPDATE OR DELETE ON supplier_spending FOR EACH ROW EXECUTE FUNCTION reject_history_change();

CREATE TRIGGER supplier_spending_no_truncate BEFORE TRUNCATE ON supplier_spending FOR EACH STATEMENT EXECUTE FUNCTION reject_history_change();

CREATE TRIGGER security_events_append_only BEFORE UPDATE OR DELETE ON security_events FOR EACH ROW EXECUTE FUNCTION reject_history_change();

CREATE TRIGGER security_events_no_truncate BEFORE TRUNCATE ON security_events FOR EACH STATEMENT EXECUTE FUNCTION reject_history_change();

CREATE TRIGGER revision_catalogue_categories_insert AFTER INSERT ON catalogue_categories FOR EACH ROW EXECUTE FUNCTION bump_revision();

CREATE TRIGGER revision_catalogue_categories_update AFTER UPDATE ON catalogue_categories FOR EACH ROW EXECUTE FUNCTION bump_revision();

CREATE TRIGGER revision_catalogue_categories_delete AFTER DELETE ON catalogue_categories FOR EACH ROW EXECUTE FUNCTION bump_revision();

CREATE TRIGGER revision_catalogue_products_insert AFTER INSERT ON catalogue_products FOR EACH ROW EXECUTE FUNCTION bump_revision();

CREATE TRIGGER revision_catalogue_products_update AFTER UPDATE ON catalogue_products FOR EACH ROW EXECUTE FUNCTION bump_revision();

CREATE TRIGGER revision_catalogue_products_delete AFTER DELETE ON catalogue_products FOR EACH ROW EXECUTE FUNCTION bump_revision();

CREATE TRIGGER revision_catalogue_items_insert AFTER INSERT ON catalogue_items FOR EACH ROW EXECUTE FUNCTION bump_revision();

CREATE TRIGGER revision_catalogue_items_update AFTER UPDATE ON catalogue_items FOR EACH ROW EXECUTE FUNCTION bump_revision();

CREATE TRIGGER revision_catalogue_items_delete AFTER DELETE ON catalogue_items FOR EACH ROW EXECUTE FUNCTION bump_revision();

CREATE TRIGGER revision_catalogue_preferences_insert AFTER INSERT ON catalogue_preferences FOR EACH ROW EXECUTE FUNCTION bump_revision();

CREATE TRIGGER revision_catalogue_preferences_update AFTER UPDATE ON catalogue_preferences FOR EACH ROW EXECUTE FUNCTION bump_revision();

CREATE TRIGGER revision_catalogue_preferences_delete AFTER DELETE ON catalogue_preferences FOR EACH ROW EXECUTE FUNCTION bump_revision();

CREATE TRIGGER revision_catalogue_batches_insert AFTER INSERT ON catalogue_batches FOR EACH ROW EXECUTE FUNCTION bump_revision();

CREATE TRIGGER revision_catalogue_batches_update AFTER UPDATE ON catalogue_batches FOR EACH ROW EXECUTE FUNCTION bump_revision();

CREATE TRIGGER revision_catalogue_batches_delete AFTER DELETE ON catalogue_batches FOR EACH ROW EXECUTE FUNCTION bump_revision();

CREATE TRIGGER revision_business_sales_insert AFTER INSERT ON business_sales FOR EACH ROW EXECUTE FUNCTION bump_revision();

CREATE TRIGGER revision_business_sales_update AFTER UPDATE ON business_sales FOR EACH ROW EXECUTE FUNCTION bump_revision();

CREATE TRIGGER revision_business_sales_delete AFTER DELETE ON business_sales FOR EACH ROW EXECUTE FUNCTION bump_revision();

CREATE TRIGGER revision_business_refunds_insert AFTER INSERT ON business_refunds FOR EACH ROW EXECUTE FUNCTION bump_revision();

CREATE TRIGGER revision_business_refunds_update AFTER UPDATE ON business_refunds FOR EACH ROW EXECUTE FUNCTION bump_revision();

CREATE TRIGGER revision_business_refunds_delete AFTER DELETE ON business_refunds FOR EACH ROW EXECUTE FUNCTION bump_revision();

CREATE TRIGGER revision_business_expenses_insert AFTER INSERT ON business_expenses FOR EACH ROW EXECUTE FUNCTION bump_revision();

CREATE TRIGGER revision_business_expenses_update AFTER UPDATE ON business_expenses FOR EACH ROW EXECUTE FUNCTION bump_revision();

CREATE TRIGGER revision_business_expenses_delete AFTER DELETE ON business_expenses FOR EACH ROW EXECUTE FUNCTION bump_revision();

CREATE TRIGGER revision_business_cash_counts_insert AFTER INSERT ON business_cash_counts FOR EACH ROW EXECUTE FUNCTION bump_revision();

CREATE TRIGGER revision_business_cash_counts_update AFTER UPDATE ON business_cash_counts FOR EACH ROW EXECUTE FUNCTION bump_revision();

CREATE TRIGGER revision_business_cash_counts_delete AFTER DELETE ON business_cash_counts FOR EACH ROW EXECUTE FUNCTION bump_revision();

CREATE TRIGGER revision_procurement_suppliers_insert AFTER INSERT ON procurement_suppliers FOR EACH ROW EXECUTE FUNCTION bump_revision();

CREATE TRIGGER revision_procurement_suppliers_update AFTER UPDATE ON procurement_suppliers FOR EACH ROW EXECUTE FUNCTION bump_revision();

CREATE TRIGGER revision_procurement_suppliers_delete AFTER DELETE ON procurement_suppliers FOR EACH ROW EXECUTE FUNCTION bump_revision();

CREATE TRIGGER revision_procurement_invoices_insert AFTER INSERT ON procurement_invoices FOR EACH ROW EXECUTE FUNCTION bump_revision();

CREATE TRIGGER revision_procurement_invoices_update AFTER UPDATE ON procurement_invoices FOR EACH ROW EXECUTE FUNCTION bump_revision();

CREATE TRIGGER revision_procurement_invoices_delete AFTER DELETE ON procurement_invoices FOR EACH ROW EXECUTE FUNCTION bump_revision();

CREATE TRIGGER revision_procurement_payments_insert AFTER INSERT ON procurement_payments FOR EACH ROW EXECUTE FUNCTION bump_revision();

CREATE TRIGGER revision_procurement_payments_update AFTER UPDATE ON procurement_payments FOR EACH ROW EXECUTE FUNCTION bump_revision();

CREATE TRIGGER revision_procurement_payments_delete AFTER DELETE ON procurement_payments FOR EACH ROW EXECUTE FUNCTION bump_revision();

CREATE TRIGGER revision_supplier_spending_insert AFTER INSERT ON supplier_spending FOR EACH ROW EXECUTE FUNCTION bump_revision();

CREATE TRIGGER revision_supplier_spending_update AFTER UPDATE ON supplier_spending FOR EACH ROW EXECUTE FUNCTION bump_revision();

CREATE TRIGGER revision_supplier_spending_delete AFTER DELETE ON supplier_spending FOR EACH ROW EXECUTE FUNCTION bump_revision();

CREATE TRIGGER revision_employee_permissions_insert AFTER INSERT ON employee_permissions FOR EACH ROW EXECUTE FUNCTION bump_revision();

CREATE TRIGGER revision_employee_permissions_update AFTER UPDATE ON employee_permissions FOR EACH ROW EXECUTE FUNCTION bump_revision();

CREATE TRIGGER revision_employee_permissions_delete AFTER DELETE ON employee_permissions FOR EACH ROW EXECUTE FUNCTION bump_revision();

CREATE TRIGGER revision_memberships_insert AFTER INSERT ON memberships FOR EACH ROW EXECUTE FUNCTION bump_revision();

CREATE TRIGGER revision_memberships_update AFTER UPDATE ON memberships FOR EACH ROW EXECUTE FUNCTION bump_revision();

CREATE TRIGGER revision_memberships_delete AFTER DELETE ON memberships FOR EACH ROW EXECUTE FUNCTION bump_revision();

CREATE TRIGGER revision_workspace_settings_insert AFTER INSERT ON workspace_settings FOR EACH ROW EXECUTE FUNCTION bump_revision();

CREATE TRIGGER revision_workspace_settings_update AFTER UPDATE ON workspace_settings FOR EACH ROW EXECUTE FUNCTION bump_revision();

CREATE TRIGGER revision_workspace_settings_delete AFTER DELETE ON workspace_settings FOR EACH ROW EXECUTE FUNCTION bump_revision();

CREATE TRIGGER customer_sale_links_append_only BEFORE UPDATE OR DELETE ON customer_sale_links FOR EACH ROW EXECUTE FUNCTION reject_history_change();

CREATE TRIGGER customer_sale_links_no_truncate BEFORE TRUNCATE ON customer_sale_links FOR EACH STATEMENT EXECUTE FUNCTION reject_history_change();

CREATE TRIGGER operations_events_append_only BEFORE UPDATE OR DELETE ON operations_events FOR EACH ROW EXECUTE FUNCTION reject_history_change();

CREATE TRIGGER operations_events_no_truncate BEFORE TRUNCATE ON operations_events FOR EACH STATEMENT EXECUTE FUNCTION reject_history_change();

CREATE TRIGGER revision_business_customers_insert AFTER INSERT ON business_customers FOR EACH ROW EXECUTE FUNCTION bump_revision();

CREATE TRIGGER revision_business_customers_update AFTER UPDATE ON business_customers FOR EACH ROW EXECUTE FUNCTION bump_revision();

CREATE TRIGGER revision_business_customers_delete AFTER DELETE ON business_customers FOR EACH ROW EXECUTE FUNCTION bump_revision();

CREATE TRIGGER revision_customer_sale_links_insert AFTER INSERT ON customer_sale_links FOR EACH ROW EXECUTE FUNCTION bump_revision();

CREATE TRIGGER revision_catalogue_barcodes_insert AFTER INSERT ON catalogue_barcodes FOR EACH ROW EXECUTE FUNCTION bump_revision();

CREATE TRIGGER revision_catalogue_barcodes_update AFTER UPDATE ON catalogue_barcodes FOR EACH ROW EXECUTE FUNCTION bump_revision();

CREATE TRIGGER revision_catalogue_barcodes_delete AFTER DELETE ON catalogue_barcodes FOR EACH ROW EXECUTE FUNCTION bump_revision();

CREATE TRIGGER revision_operations_events_insert AFTER INSERT ON operations_events FOR EACH ROW EXECUTE FUNCTION bump_revision();

ALTER TABLE workspaces ENABLE ROW LEVEL SECURITY;

ALTER TABLE users ENABLE ROW LEVEL SECURITY;

ALTER TABLE memberships ENABLE ROW LEVEL SECURITY;

ALTER TABLE workspace_settings ENABLE ROW LEVEL SECURITY;

ALTER TABLE catalogue_categories ENABLE ROW LEVEL SECURITY;

ALTER TABLE catalogue_products ENABLE ROW LEVEL SECURITY;

ALTER TABLE catalogue_items ENABLE ROW LEVEL SECURITY;

ALTER TABLE catalogue_preferences ENABLE ROW LEVEL SECURITY;

ALTER TABLE catalogue_audit ENABLE ROW LEVEL SECURITY;

ALTER TABLE catalogue_stock_movements ENABLE ROW LEVEL SECURITY;

ALTER TABLE catalogue_batches ENABLE ROW LEVEL SECURITY;

ALTER TABLE business_sales ENABLE ROW LEVEL SECURITY;

ALTER TABLE business_sale_lines ENABLE ROW LEVEL SECURITY;

ALTER TABLE business_sale_picks ENABLE ROW LEVEL SECURITY;

ALTER TABLE business_expenses ENABLE ROW LEVEL SECURITY;

ALTER TABLE business_refunds ENABLE ROW LEVEL SECURITY;

ALTER TABLE business_cash_counts ENABLE ROW LEVEL SECURITY;

ALTER TABLE procurement_suppliers ENABLE ROW LEVEL SECURITY;

ALTER TABLE procurement_invoices ENABLE ROW LEVEL SECURITY;

ALTER TABLE procurement_lines ENABLE ROW LEVEL SECURITY;

ALTER TABLE procurement_payments ENABLE ROW LEVEL SECURITY;

ALTER TABLE procurement_supplier_events ENABLE ROW LEVEL SECURITY;

ALTER TABLE supplier_spending ENABLE ROW LEVEL SECURITY;

ALTER TABLE workspace_revision ENABLE ROW LEVEL SECURITY;

ALTER TABLE employee_permissions ENABLE ROW LEVEL SECURITY;

ALTER TABLE security_events ENABLE ROW LEVEL SECURITY;

ALTER TABLE expense_request_refs ENABLE ROW LEVEL SECURITY;

ALTER TABLE business_customers ENABLE ROW LEVEL SECURITY;

ALTER TABLE customer_sale_links ENABLE ROW LEVEL SECURITY;

ALTER TABLE catalogue_barcodes ENABLE ROW LEVEL SECURITY;

ALTER TABLE operations_events ENABLE ROW LEVEL SECURITY;

ALTER TABLE email_report_settings ENABLE ROW LEVEL SECURITY;

ALTER TABLE email_report_jobs ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON ALL TABLES IN SCHEMA dosely_data FROM PUBLIC, anon, authenticated;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA dosely_data FROM PUBLIC, anon, authenticated;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA dosely_data FROM PUBLIC, anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA dosely_data REVOKE ALL ON TABLES FROM PUBLIC, anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA dosely_data REVOKE ALL ON SEQUENCES FROM PUBLIC, anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA dosely_data REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC, anon, authenticated;

-- 007_single_pharmacy_binding.sql
-- Private identity binding for the Phase 20 backend.
-- Apply only after 001–006 in a staging project. This does not choose an owner
-- automatically, change public registration, or delete any existing account.

-- Refresh from the authoritative cloud account directory. Not callable by the
-- browser. Historical mirrors remain for ledger references; no password data.
CREATE FUNCTION dosely_data.refresh_directory() RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE w uuid;
BEGIN
 SELECT id::uuid INTO w FROM dosely_data.workspaces;
 IF w IS NULL THEN RAISE EXCEPTION 'Pharmacy not bound' USING ERRCODE='55000'; END IF;

 INSERT INTO dosely_data.users(id,full_name,email,phone,created_at,updated_at)
 SELECT p.id::text,p.full_name,a.email, p.phone,
 to_char(p.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
 to_char(p.updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
 FROM public.profiles p JOIN auth.users a ON a.id=p.id
 JOIN public.memberships m ON m.user_id=p.id AND m.workspace_id=w
 WHERE a.email IS NOT NULL
 ON CONFLICT(id) DO UPDATE SET full_name=excluded.full_name,email=excluded.email,
 phone=excluded.phone,updated_at=excluded.updated_at;

 INSERT INTO dosely_data.memberships(id,workspace_id,user_id,employee_id,role,status,created_at,updated_at)
 SELECT m.id::text,m.workspace_id::text,m.user_id::text,m.employee_id,m.role,
 CASE WHEN a.email_confirmed_at IS NULL OR a.email IS NULL THEN 'deactivated' ELSE m.status END,
 to_char(m.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
 to_char(m.updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
 FROM public.memberships m JOIN auth.users a ON a.id=m.user_id
 JOIN dosely_data.users u ON u.id=m.user_id::text WHERE m.workspace_id=w
 ON CONFLICT(id) DO UPDATE SET employee_id=excluded.employee_id,role=excluded.role,
 status=excluded.status,updated_at=excluded.updated_at
 WHERE (memberships.employee_id,memberships.role,memberships.status,memberships.updated_at)
 IS DISTINCT FROM (excluded.employee_id,excluded.role,excluded.status,excluded.updated_at);

 UPDATE dosely_data.memberships d SET status='deactivated',
 updated_at=to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
 WHERE d.workspace_id=w::text AND d.status<>'deactivated' AND NOT EXISTS(
 SELECT 1 FROM public.memberships m JOIN auth.users a ON a.id=m.user_id
 WHERE m.id::text=d.id AND m.workspace_id=w AND a.email IS NOT NULL AND a.email_confirmed_at IS NOT NULL);

END; $$;

-- Explicitly bind one existing confirmed owner and their workspace as a
-- privileged setup action. A second binding is rejected, not silently switched.
CREATE FUNCTION dosely_data.bind_pharmacy(p_workspace uuid,p_owner uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE selected_id text;
BEGIN
 PERFORM pg_catalog.pg_advisory_xact_lock(200026);
 SELECT id INTO selected_id FROM dosely_data.workspaces;
 IF selected_id IS NOT NULL AND selected_id<>p_workspace::text THEN
   RAISE EXCEPTION 'Another pharmacy is already bound' USING ERRCODE='23514';
 END IF;
 IF NOT EXISTS(SELECT 1 FROM public.memberships m JOIN auth.users a ON a.id=m.user_id
 WHERE m.workspace_id=p_workspace AND m.user_id=p_owner AND m.role='owner'
 AND m.status='active' AND a.email_confirmed_at IS NOT NULL AND a.email IS NOT NULL) THEN
   RAISE EXCEPTION 'A verified active owner is required' USING ERRCODE='42501';
 END IF;
 INSERT INTO dosely_data.workspaces(id,name,email,phone,address,created_at,updated_at)
 SELECT id::text,name,email,phone,address,
 to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
 to_char(updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
 FROM public.workspaces WHERE id=p_workspace
 ON CONFLICT(id) DO NOTHING;
 INSERT INTO dosely_data.workspace_settings(workspace_id,currency,timezone,expiry_warning_days,updated_at)
 SELECT workspace_id::text,currency,timezone,expiry_warning_days,
 to_char(updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
 FROM public.workspace_settings WHERE workspace_id=p_workspace
 ON CONFLICT(workspace_id) DO NOTHING;
 INSERT INTO dosely_data.workspace_revision(workspace_id,revision) VALUES(p_workspace::text,0)
 ON CONFLICT(workspace_id) DO NOTHING;
 PERFORM dosely_data.refresh_directory();
END; $$;

-- Trusted backend use only. Never let a browser provide p_user_id: derive it
-- from Supabase Auth's validated access token on each request. The current
-- membership and email verification are checked against the authoritative tables
-- even if a previously mirrored membership is stale.
CREATE FUNCTION dosely_data.resolve_actor(p_user_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
 SELECT jsonb_build_object(
 'user',jsonb_build_object('id',u.id,'fullName',p.full_name,'email',u.email,'role',m.role,'employeeId',m.employee_id),
 'membershipId',m.id,'workspace',jsonb_build_object('id',w.id,'name',w.name),
 'denied',COALESCE(ep.denied_json::jsonb,'[]'::jsonb)
 )
 FROM auth.users u JOIN public.profiles p ON p.id=u.id
 JOIN public.memberships m ON m.user_id=u.id
 JOIN dosely_data.workspaces w ON w.id=m.workspace_id::text
 LEFT JOIN dosely_data.employee_permissions ep ON ep.workspace_id=w.id AND ep.membership_id=m.id::text
 WHERE u.id=p_user_id AND m.status='active' AND u.email_confirmed_at IS NOT NULL AND u.email IS NOT NULL;
$$;

REVOKE ALL ON FUNCTION dosely_data.bind_pharmacy(uuid,uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION dosely_data.refresh_directory() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION dosely_data.resolve_actor(uuid) FROM PUBLIC, anon, authenticated;
-- Grant only these identity functions. Table access will be added to the
-- dedicated backend connection after the API and authorization tests pass.
GRANT USAGE ON SCHEMA dosely_data TO service_role;
GRANT EXECUTE ON FUNCTION dosely_data.refresh_directory(), dosely_data.resolve_actor(uuid) TO service_role;

-- Edit only the three strings below. They must identify YOUR confirmed owner.
DO $setup$
DECLARE
  owner_email text := 'REPLACE_OWNER_EMAIL';
  pharmacy_name text := 'REPLACE_PHARMACY_NAME';
  owner_name text := 'REPLACE_OWNER_FULL_NAME';
  uid uuid; ws uuid;
BEGIN
  IF owner_email LIKE 'REPLACE_%' OR pharmacy_name LIKE 'REPLACE_%' OR owner_name LIKE 'REPLACE_%' THEN
    RAISE EXCEPTION 'Edit the owner email, pharmacy name and full name first';
  END IF;
  SELECT id INTO STRICT uid FROM auth.users 
    WHERE lower(email)=lower(owner_email) AND email_confirmed_at IS NOT NULL;
  SELECT workspace_id INTO ws FROM public.memberships WHERE user_id=uid AND role='owner' AND status='active';
  IF ws IS NULL THEN
    PERFORM set_config('request.jwt.claim.sub',uid::text,true);
    ws:=dosely_private.create_owner_workspace(pharmacy_name,owner_name);
    PERFORM set_config('request.jwt.claim.sub','',true);
  END IF;
  PERFORM dosely_data.bind_pharmacy(ws,uid);
END;
$setup$;
-- 008_disable_public_owner_registration.sql
-- Activation only (after explicit binding and staging API tests).
-- This blocks new public business creation without affecting existing records
-- or employee invitation acceptance. It is deliberately separate from the
-- additive foundation migration.

DO $$
BEGIN
 IF (SELECT count(*) FROM dosely_data.workspaces) <> 1 THEN
  RAISE EXCEPTION 'Bind the intended pharmacy before disabling registration';
 END IF;
END $$;
REVOKE EXECUTE ON FUNCTION public.create_owner_workspace(text,text)
 FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION dosely_private.create_owner_workspace(text,text)
 FROM PUBLIC, anon, authenticated;

-- 009_cloud_business_backend.sql
-- Private backend capabilities. This role has no password/login and is never a
-- browser role. The eventual hosted API will use a separately provisioned login.

CREATE ROLE dosely_backend NOLOGIN NOBYPASSRLS NOINHERIT;
GRANT USAGE ON SCHEMA dosely_data TO dosely_backend;
GRANT EXECUTE ON FUNCTION dosely_data.refresh_directory(), dosely_data.resolve_actor(uuid) TO dosely_backend;
-- Explicit table list, deliberately excluding email report jobs/settings.
DO $$
DECLARE t text;
BEGIN
 FOREACH t IN ARRAY ARRAY['workspaces','users','memberships','workspace_settings','workspace_revision',
 'catalogue_categories','catalogue_products','catalogue_items','catalogue_preferences','catalogue_batches',
 'catalogue_audit','catalogue_stock_movements','business_sales','business_sale_lines','business_sale_picks',
 'business_expenses','business_refunds','business_cash_counts','procurement_suppliers','procurement_invoices',
 'procurement_lines','procurement_payments','procurement_supplier_events','supplier_spending',
 'employee_permissions','security_events','expense_request_refs','business_customers','customer_sale_links',
 'catalogue_barcodes','operations_events']
 LOOP
 EXECUTE format('GRANT SELECT ON dosely_data.%I TO dosely_backend',t);
 EXECUTE format('CREATE POLICY api_read ON dosely_data.%I FOR SELECT TO dosely_backend USING (true)',t);
 END LOOP;
 FOREACH t IN ARRAY ARRAY['catalogue_categories','catalogue_products','catalogue_items','catalogue_preferences',
 'catalogue_batches','catalogue_audit','catalogue_stock_movements','business_sales','business_sale_lines',
 'business_sale_picks','business_expenses','business_refunds','business_cash_counts','procurement_suppliers',
 'procurement_invoices','procurement_lines','procurement_payments','procurement_supplier_events',
 'supplier_spending','employee_permissions','security_events','expense_request_refs','business_customers',
 'customer_sale_links','catalogue_barcodes','operations_events']
 LOOP
 EXECUTE format('GRANT INSERT ON dosely_data.%I TO dosely_backend',t);
 EXECUTE format('CREATE POLICY api_insert ON dosely_data.%I FOR INSERT TO dosely_backend WITH CHECK (true)',t);
 END LOOP;
 FOREACH t IN ARRAY ARRAY['catalogue_categories','catalogue_products','catalogue_items','catalogue_preferences',
 'catalogue_batches','procurement_suppliers','employee_permissions','business_customers','catalogue_barcodes']
 LOOP
 EXECUTE format('GRANT UPDATE ON dosely_data.%I TO dosely_backend',t);
 EXECUTE format('CREATE POLICY api_update ON dosely_data.%I FOR UPDATE TO dosely_backend USING (true) WITH CHECK (true)',t);
 END LOOP;
END; $$;
-- Revision triggers are owned by the schema owner. Do not let the API reset
-- the revision itself; elevate only this narrowly scoped trigger function.
ALTER FUNCTION dosely_data.bump_revision() SECURITY DEFINER;
ALTER FUNCTION dosely_data.bump_revision() SET search_path = dosely_data, pg_catalog;
-- Identity sequences for append-only rows. No access to report-job sequences.
DO $$
DECLARE s record;
BEGIN
 FOR s IN SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
 WHERE n.nspname='dosely_data' AND c.relkind='S' AND c.relname NOT LIKE 'email_report_%'
 LOOP EXECUTE format('GRANT USAGE ON SEQUENCE dosely_data.%I TO dosely_backend',s.relname); END LOOP;
END; $$;
GRANT SELECT ON dosely_data.all_supplier_spending,dosely_data.all_business_expenses TO dosely_backend;
-- Lock the active membership and auth account for the request's lifetime so a
-- concurrent suspension cannot race a business write after authorization.
CREATE FUNCTION dosely_data.authorize_actor(p_user_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE actor jsonb;
BEGIN
 PERFORM 1 FROM public.memberships m
 JOIN auth.users u ON u.id=m.user_id
 JOIN dosely_data.workspaces w ON w.id=m.workspace_id::text
 WHERE u.id=p_user_id AND m.status='active' AND u.email_confirmed_at IS NOT NULL
 AND u.email IS NOT NULL FOR SHARE OF m,u;
 IF NOT FOUND THEN RETURN NULL; END IF;
 actor:=dosely_data.resolve_actor(p_user_id);
 IF actor IS NULL THEN RETURN NULL; END IF;
 PERFORM dosely_data.refresh_directory();
 RETURN actor;
END; $$;
REVOKE ALL ON FUNCTION dosely_data.authorize_actor(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION dosely_data.authorize_actor(uuid) TO dosely_backend;

-- 010_cloud_services.sql
-- Run after 008 and 009. Restricted runtime grants, staff admin entry points,
-- short-lived report queue and per-user confirmation limits.

GRANT SELECT, INSERT, UPDATE ON dosely_data.email_report_settings TO dosely_backend;
GRANT SELECT, INSERT, UPDATE, DELETE ON dosely_data.email_report_jobs TO dosely_backend;
CREATE POLICY internal_reports ON dosely_data.email_report_settings TO dosely_backend USING (true) WITH CHECK (true);
CREATE POLICY internal_report_jobs ON dosely_data.email_report_jobs TO dosely_backend USING (true) WITH CHECK (true);
GRANT USAGE ON SEQUENCE dosely_data.email_report_jobs_rowid_seq TO dosely_backend;

-- Do not let a browser call the original owner mutations directly, bypassing
-- password confirmation. A trusted backend supplies the Auth-verified actor.
REVOKE EXECUTE ON FUNCTION public.manage_employees(uuid,text,jsonb),
 dosely_private.manage_employees(uuid,text,jsonb) FROM PUBLIC, anon, authenticated, service_role;
CREATE FUNCTION dosely_data.employee_action(p_user uuid,p_action text,p_payload jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE a jsonb; previous_sub text; answer jsonb;
BEGIN
 a:=dosely_data.resolve_actor(p_user);
 IF a IS NULL OR a#>>'{user,role}' <> 'owner' THEN
  RAISE EXCEPTION 'Owner required' USING ERRCODE='42501';
 END IF;
 previous_sub:=current_setting('request.jwt.claim.sub',true);
 PERFORM set_config('request.jwt.claim.sub',p_user::text,true);
 answer:=dosely_private.manage_employees((a#>>'{workspace,id}')::uuid,p_action,p_payload);
 PERFORM set_config('request.jwt.claim.sub',coalesce(previous_sub,''),true);
 PERFORM dosely_data.refresh_directory();
 RETURN answer;
END; $$;
REVOKE ALL ON FUNCTION dosely_data.employee_action(uuid,text,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION dosely_data.employee_action(uuid,text,jsonb) TO dosely_backend;

-- Only pending invitations for the bound pharmacy can start account creation.
CREATE FUNCTION dosely_data.invited_workspace(p_email text,p_hash text)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT w.name FROM dosely_private.employee_invitations i
 JOIN dosely_data.workspaces w ON w.id=i.workspace_id::text
 WHERE i.email=lower(btrim(p_email)) AND i.token_hash=p_hash
 AND i.state='pending' AND i.expires_at>now()
 LIMIT 1
$$;
REVOKE ALL ON FUNCTION dosely_data.invited_workspace(text,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION dosely_data.invited_workspace(text,text) TO dosely_backend;

REVOKE EXECUTE ON FUNCTION public.accept_employee_invite(text),
 dosely_private.accept_employee_invite(text) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION dosely_data.activate_invited(p_user uuid,p_hash text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE answer jsonb; previous_sub text;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM dosely_private.employee_invitations i
 JOIN dosely_data.workspaces w ON w.id=i.workspace_id::text
 JOIN auth.users u ON u.id=p_user AND lower(u.email)=i.email
 WHERE i.token_hash=p_hash AND u.email_confirmed_at IS NOT NULL) THEN
 RAISE EXCEPTION 'Invitation not valid' USING ERRCODE='42501'; END IF;
 previous_sub:=current_setting('request.jwt.claim.sub',true);
 PERFORM set_config('request.jwt.claim.sub',p_user::text,true);
 answer:=dosely_private.accept_employee_invite(p_hash);
 PERFORM set_config('request.jwt.claim.sub',coalesce(previous_sub,''),true);
 PERFORM dosely_data.refresh_directory();
 RETURN answer;
END; $$;
REVOKE ALL ON FUNCTION dosely_data.activate_invited(uuid,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION dosely_data.activate_invited(uuid,text) TO dosely_backend;

CREATE TABLE dosely_data.confirmation_limits (
 scope text PRIMARY KEY, start_at timestamptz NOT NULL, attempts integer NOT NULL CHECK(attempts>0)
);
ALTER TABLE dosely_data.confirmation_limits ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON dosely_data.confirmation_limits TO dosely_backend;
CREATE POLICY server_confirmation_limits ON dosely_data.confirmation_limits TO dosely_backend USING(true) WITH CHECK(true);

COMMIT;
