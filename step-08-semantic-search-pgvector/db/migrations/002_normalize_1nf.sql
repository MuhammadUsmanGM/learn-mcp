-- Migration 002: First Normal Form (1NF)
-- Rule: Every cell holds a single atomic value; no repeating groups or comma-separated lists.
-- Breaks in 001: rows 6 and 17 stored two products in product_sku, product_name, and category_name.

CREATE TABLE IF NOT EXISTS staging.sales_1nf (
  org_id TEXT NOT NULL,
  order_code TEXT NOT NULL,
  line_number INTEGER NOT NULL,
  order_date DATE NOT NULL,
  order_status TEXT NOT NULL,
  customer_code TEXT NOT NULL,
  customer_name TEXT NOT NULL,
  customer_email TEXT NOT NULL,
  customer_city TEXT NOT NULL,
  product_sku TEXT NOT NULL,
  product_name TEXT NOT NULL,
  category_name TEXT NOT NULL,
  category_tax_pct NUMERIC(5,2) NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  unit_price_pkr NUMERIC(12,2) NOT NULL CHECK (unit_price_pkr > 0),
  PRIMARY KEY (org_id, order_code, line_number)
);

-- Copy already-atomic rows from flat_sales
INSERT INTO staging.sales_1nf (
  org_id, order_code, line_number, order_date, order_status,
  customer_code, customer_name, customer_email, customer_city,
  product_sku, product_name, category_name, category_tax_pct,
  quantity, unit_price_pkr
)
SELECT
  org_id,
  order_code,
  ROW_NUMBER() OVER (PARTITION BY org_id, order_code ORDER BY row_id) AS line_number,
  order_date,
  order_status,
  customer_code,
  customer_name,
  customer_email,
  customer_city,
  product_sku,
  product_name,
  category_name,
  category_tax_pct,
  quantity,
  unit_price_pkr
FROM staging.flat_sales
WHERE product_sku NOT LIKE '%,%'
ON CONFLICT DO NOTHING;

-- Split the two multi-product rows (ORD-2026-005 and ORD-2026-015) into atomic 1NF rows
INSERT INTO staging.sales_1nf (
  org_id, order_code, line_number, order_date, order_status,
  customer_code, customer_name, customer_email, customer_city,
  product_sku, product_name, category_name, category_tax_pct,
  quantity, unit_price_pkr
) VALUES
  ('demo_stockroom', 'ORD-2026-005', 1, '2026-03-05', 'delivered', 'CUST-02', 'Lahore Traders',       'sana@lahoretraders.pk', 'Lahore',     'SKU-RICE-25',  'Basmati Rice 25kg',  'Grains',    5.00,  10, 8200.00),
  ('demo_stockroom', 'ORD-2026-005', 2, '2026-03-05', 'delivered', 'CUST-02', 'Lahore Traders',       'sana@lahoretraders.pk', 'Lahore',     'SKU-OIL-05',   'Cooking Oil 5L',     'Oils',      10.00, 10, 2600.00),
  ('demo_stockroom', 'ORD-2026-015', 1, '2026-09-21', 'shipped',   'CUST-06', 'Faisalabad CashCarry', 'usman@fsdcc.pk',        'Faisalabad', 'SKU-TEA-01',   'Black Tea 1kg',      'Beverages', 12.00, 20, 1500.00),
  ('demo_stockroom', 'ORD-2026-015', 2, '2026-09-21', 'shipped',   'CUST-06', 'Faisalabad CashCarry', 'usman@fsdcc.pk',        'Faisalabad', 'SKU-SPICE-01', 'Biryani Masala 1kg', 'Spices',    8.00,  20, 980.00)
ON CONFLICT DO NOTHING;
