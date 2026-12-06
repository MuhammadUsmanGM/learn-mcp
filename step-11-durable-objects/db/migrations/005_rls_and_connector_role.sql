-- Migration 005: Forced Row-Level Security (RLS) + Least-Privilege Connector Role
-- Closes book lessons 19.8, 19.9, and 19.10:
--   1. Connector role created in SQL with NOBYPASSRLS (never via Neon Console, which grants neon_superuser).
--   2. ENABLE and FORCE ROW LEVEL SECURITY on every business table (applies even to table owner).
--   3. Policies apply to ALL roles with both USING and WITH CHECK failing closed when app.tenant_id is unset.
--   4. TRUNCATE revoked from both roles (RLS does not govern TRUNCATE).

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'stockroom_connector') THEN
    CREATE ROLE stockroom_connector
      LOGIN
      NOSUPERUSER
      NOCREATEDB
      NOCREATEROLE
      NOINHERIT
      NOBYPASSRLS;
  ELSE
    ALTER ROLE stockroom_connector
      NOSUPERUSER
      NOCREATEDB
      NOCREATEROLE
      NOINHERIT
      NOBYPASSRLS;
  END IF;
END
$$;

-- Least-privilege DML grants only (no DDL, no TRUNCATE, no schema changes)
GRANT USAGE ON SCHEMA public TO stockroom_connector;
GRANT USAGE ON SCHEMA staging TO stockroom_connector;

GRANT SELECT, INSERT, UPDATE, DELETE ON
  public.customers,
  public.categories,
  public.products,
  public.orders,
  public.order_items
TO stockroom_connector;

GRANT SELECT ON staging.flat_sales TO stockroom_connector;

-- Close TRUNCATE gap: RLS does not apply to TRUNCATE
REVOKE TRUNCATE ON
  public.customers,
  public.categories,
  public.products,
  public.orders,
  public.order_items
FROM PUBLIC, stockroom_connector, CURRENT_USER;

-- Enable AND Force Row-Level Security on every business table
ALTER TABLE public.customers   ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.customers   FORCE  ROW LEVEL SECURITY;

ALTER TABLE public.categories  ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.categories  FORCE  ROW LEVEL SECURITY;

ALTER TABLE public.products    ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.products    FORCE  ROW LEVEL SECURITY;

ALTER TABLE public.orders      ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.orders      FORCE  ROW LEVEL SECURITY;

ALTER TABLE public.order_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.order_items FORCE  ROW LEVEL SECURITY;

ALTER TABLE staging.flat_sales ENABLE ROW LEVEL SECURITY;
ALTER TABLE staging.flat_sales FORCE  ROW LEVEL SECURITY;

-- Policies for ALL roles: USING (read/update/delete visibility) + WITH CHECK (insert/update guard)
-- Fails closed: current_setting('app.tenant_id', true) returns NULL when unset, matching no rows.
DROP POLICY IF EXISTS tenant_isolation_customers ON public.customers;
CREATE POLICY tenant_isolation_customers ON public.customers
  FOR ALL
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

DROP POLICY IF EXISTS tenant_isolation_categories ON public.categories;
CREATE POLICY tenant_isolation_categories ON public.categories
  FOR ALL
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

DROP POLICY IF EXISTS tenant_isolation_products ON public.products;
CREATE POLICY tenant_isolation_products ON public.products
  FOR ALL
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

DROP POLICY IF EXISTS tenant_isolation_orders ON public.orders;
CREATE POLICY tenant_isolation_orders ON public.orders
  FOR ALL
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

DROP POLICY IF EXISTS tenant_isolation_order_items ON public.order_items;
CREATE POLICY tenant_isolation_order_items ON public.order_items
  FOR ALL
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

DROP POLICY IF EXISTS tenant_isolation_flat_sales ON staging.flat_sales;
CREATE POLICY tenant_isolation_flat_sales ON staging.flat_sales
  FOR ALL
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
