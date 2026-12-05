-- Migration 003: Second Normal Form (2NF)
-- Rule: In a table with a composite primary key (org_id, order_code, line_number),
--       every non-key column must depend on the WHOLE key, not part of it.
-- Breaks in 002: order_date, order_status, and customer_* depend only on (org_id, order_code);
--                product_name, category_name, and category_tax_pct depend only on product_sku.
-- Copy on purpose: unit_price_pkr stays on order_items_2nf so historical invoice prices never
--                  change when the catalog price changes later.

CREATE TABLE IF NOT EXISTS staging.orders_2nf (
  org_id TEXT NOT NULL,
  order_code TEXT NOT NULL,
  order_date DATE NOT NULL,
  order_status TEXT NOT NULL,
  customer_code TEXT NOT NULL,
  customer_name TEXT NOT NULL,
  customer_email TEXT NOT NULL,
  customer_city TEXT NOT NULL,
  PRIMARY KEY (org_id, order_code)
);

CREATE TABLE IF NOT EXISTS staging.products_2nf (
  org_id TEXT NOT NULL,
  product_sku TEXT NOT NULL,
  product_name TEXT NOT NULL,
  category_name TEXT NOT NULL,
  category_tax_pct NUMERIC(5,2) NOT NULL,
  catalog_price_pkr NUMERIC(12,2) NOT NULL,
  PRIMARY KEY (org_id, product_sku)
);

CREATE TABLE IF NOT EXISTS staging.order_items_2nf (
  org_id TEXT NOT NULL,
  order_code TEXT NOT NULL,
  line_number INTEGER NOT NULL,
  product_sku TEXT NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  unit_price_pkr NUMERIC(12,2) NOT NULL CHECK (unit_price_pkr > 0),
  PRIMARY KEY (org_id, order_code, line_number),
  FOREIGN KEY (org_id, order_code) REFERENCES staging.orders_2nf (org_id, order_code),
  FOREIGN KEY (org_id, product_sku) REFERENCES staging.products_2nf (org_id, product_sku)
);

INSERT INTO staging.orders_2nf (
  org_id, order_code, order_date, order_status,
  customer_code, customer_name, customer_email, customer_city
)
SELECT DISTINCT ON (org_id, order_code)
  org_id, order_code, order_date, order_status,
  customer_code, customer_name, customer_email, customer_city
FROM staging.sales_1nf
ORDER BY org_id, order_code, line_number
ON CONFLICT DO NOTHING;

INSERT INTO staging.products_2nf (
  org_id, product_sku, product_name, category_name, category_tax_pct, catalog_price_pkr
)
SELECT DISTINCT ON (org_id, product_sku)
  org_id, product_sku, product_name, category_name, category_tax_pct, unit_price_pkr
FROM staging.sales_1nf
ORDER BY org_id, product_sku, order_date DESC
ON CONFLICT DO NOTHING;

INSERT INTO staging.order_items_2nf (
  org_id, order_code, line_number, product_sku, quantity, unit_price_pkr
)
SELECT
  org_id, order_code, line_number, product_sku, quantity, unit_price_pkr
FROM staging.sales_1nf
ON CONFLICT DO NOTHING;
