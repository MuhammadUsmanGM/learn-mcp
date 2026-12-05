-- Migration 004: Third Normal Form (3NF) — Production Sales Schema
-- Rule: No non-key column may depend on another non-key column (no transitive dependencies).
-- Breaks in 003:
--   - In orders_2nf: customer_name, customer_email, customer_city depend on customer_code (not order_code).
--   - In products_2nf: category_tax_pct depends on category_name (not product_sku).
-- Multi-tenancy: Every table includes org_id in its PRIMARY KEY and every FOREIGN KEY so
--                no row can ever reference another company's row.

CREATE TABLE IF NOT EXISTS public.customers (
  org_id TEXT NOT NULL,
  id TEXT NOT NULL,
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  city TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (org_id, id),
  UNIQUE (org_id, email)
);

CREATE TABLE IF NOT EXISTS public.categories (
  org_id TEXT NOT NULL,
  id TEXT NOT NULL,
  name TEXT NOT NULL,
  tax_rate_pct NUMERIC(5,2) NOT NULL CHECK (tax_rate_pct >= 0 AND tax_rate_pct <= 100),
  PRIMARY KEY (org_id, id),
  UNIQUE (org_id, name)
);

CREATE TABLE IF NOT EXISTS public.products (
  org_id TEXT NOT NULL,
  id TEXT NOT NULL,
  category_id TEXT NOT NULL,
  sku TEXT NOT NULL,
  name TEXT NOT NULL,
  catalog_price_pkr NUMERIC(12,2) NOT NULL CHECK (catalog_price_pkr > 0),
  active BOOLEAN NOT NULL DEFAULT TRUE,
  PRIMARY KEY (org_id, id),
  UNIQUE (org_id, sku),
  FOREIGN KEY (org_id, category_id) REFERENCES public.categories (org_id, id)
);

CREATE TABLE IF NOT EXISTS public.orders (
  org_id TEXT NOT NULL,
  id TEXT NOT NULL,
  customer_id TEXT NOT NULL,
  order_date DATE NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'confirmed', 'shipped', 'delivered', 'cancelled')),
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (org_id, id),
  FOREIGN KEY (org_id, customer_id) REFERENCES public.customers (org_id, id)
);

CREATE TABLE IF NOT EXISTS public.order_items (
  org_id TEXT NOT NULL,
  order_id TEXT NOT NULL,
  line_number INTEGER NOT NULL CHECK (line_number > 0),
  product_id TEXT NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  -- Copy on purpose: preserves historical sale price even when products.catalog_price_pkr changes
  unit_price_pkr NUMERIC(12,2) NOT NULL CHECK (unit_price_pkr > 0),
  PRIMARY KEY (org_id, order_id, line_number),
  FOREIGN KEY (org_id, order_id) REFERENCES public.orders (org_id, id) ON DELETE CASCADE,
  FOREIGN KEY (org_id, product_id) REFERENCES public.products (org_id, id)
);

CREATE INDEX IF NOT EXISTS idx_orders_org_date ON public.orders (org_id, order_date);
CREATE INDEX IF NOT EXISTS idx_orders_org_customer ON public.orders (org_id, customer_id);
CREATE INDEX IF NOT EXISTS idx_order_items_org_product ON public.order_items (org_id, product_id);

-- Populate customers (picking the latest canonical city per customer so Karachi Foods has one city)
INSERT INTO public.customers (org_id, id, name, email, city)
SELECT DISTINCT ON (org_id, customer_code)
  org_id,
  customer_code AS id,
  customer_name AS name,
  customer_email AS email,
  customer_city AS city
FROM staging.orders_2nf
ORDER BY org_id, customer_code, order_date DESC
ON CONFLICT DO NOTHING;

-- Populate categories
INSERT INTO public.categories (org_id, id, name, tax_rate_pct)
SELECT DISTINCT ON (org_id, category_name)
  org_id,
  'CAT-' || UPPER(LEFT(category_name, 4)) AS id,
  category_name AS name,
  category_tax_pct AS tax_rate_pct
FROM staging.products_2nf
ORDER BY org_id, category_name
ON CONFLICT DO NOTHING;

-- Populate products
INSERT INTO public.products (org_id, id, category_id, sku, name, catalog_price_pkr)
SELECT
  p.org_id,
  p.product_sku AS id,
  c.id AS category_id,
  p.product_sku AS sku,
  p.product_name AS name,
  p.catalog_price_pkr
FROM staging.products_2nf p
JOIN public.categories c
  ON c.org_id = p.org_id AND c.name = p.category_name
ON CONFLICT DO NOTHING;

-- Populate orders
INSERT INTO public.orders (org_id, id, customer_id, order_date, status)
SELECT
  org_id,
  order_code AS id,
  customer_code AS customer_id,
  order_date,
  order_status AS status
FROM staging.orders_2nf
ON CONFLICT DO NOTHING;

-- Populate order_items
INSERT INTO public.order_items (org_id, order_id, line_number, product_id, quantity, unit_price_pkr)
SELECT
  org_id,
  order_code AS order_id,
  line_number,
  product_sku AS product_id,
  quantity,
  unit_price_pkr
FROM staging.order_items_2nf
ON CONFLICT DO NOTHING;
