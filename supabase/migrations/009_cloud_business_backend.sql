-- Private backend capabilities. This role has no password/login and is never a
-- browser role. The eventual hosted API will use a separately provisioned login.
BEGIN;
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
COMMIT;
