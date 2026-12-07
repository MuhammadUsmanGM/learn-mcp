-- Migration 001: Unnormalized flat sales spreadsheet in staging.flat_sales
-- Deliberately demonstrates 1NF, 2NF, and 3NF anomalies:
--   1. Multi-product cells (comma-separated products in one cell) -> breaks 1NF
--   2. Repeated customer city with drift ("Karachi" vs "Karachi (Korangi)") -> update anomaly
--   3. Repeated product name, category, and catalog price -> update/insert/delete anomalies

CREATE SCHEMA IF NOT EXISTS staging;

CREATE TABLE IF NOT EXISTS staging.flat_sales (
  row_id INTEGER PRIMARY KEY,
  org_id TEXT NOT NULL,
  order_code TEXT NOT NULL,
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
  quantity INTEGER NOT NULL,
  unit_price_pkr NUMERIC(12,2) NOT NULL
);

INSERT INTO staging.flat_sales (
  row_id, org_id, order_code, order_date, order_status,
  customer_code, customer_name, customer_email, customer_city,
  product_sku, product_name, category_name, category_tax_pct,
  quantity, unit_price_pkr
) VALUES
  -- Q1 2026
  (1,  'demo_stockroom', 'ORD-2026-001', '2026-01-12', 'delivered', 'CUST-01', 'Karachi Foods',       'ali@karachifoods.pk',     'Karachi',           'SKU-RICE-25', 'Basmati Rice 25kg',   'Grains',    5.00,  20, 8200.00),
  (2,  'demo_stockroom', 'ORD-2026-001', '2026-01-12', 'delivered', 'CUST-01', 'Karachi Foods',       'ali@karachifoods.pk',     'Karachi',           'SKU-OIL-05',  'Cooking Oil 5L',      'Oils',      10.00, 30, 2600.00),
  (3,  'demo_stockroom', 'ORD-2026-002', '2026-01-24', 'delivered', 'CUST-02', 'Lahore Traders',      'sana@lahoretraders.pk',   'Lahore',            'SKU-FLOUR-20','Whole Wheat Flour 20kg','Grains',   5.00,  40, 2900.00),
  (4,  'demo_stockroom', 'ORD-2026-003', '2026-02-08', 'delivered', 'CUST-03', 'Islamabad Mart',      'bilal@isbmart.pk',        'Islamabad',         'SKU-TEA-01',  'Black Tea 1kg',       'Beverages', 12.00, 50, 1450.00),
  (5,  'demo_stockroom', 'ORD-2026-004', '2026-02-19', 'delivered', 'CUST-04', 'Multan Distributors', 'hamza@multandist.pk',     'Multan',            'SKU-SUGAR-50','Refined Sugar 50kg',  'Grains',    5.00,  15, 7400.00),
  -- Deliberate 1NF violation: multiple products packed into one spreadsheet cell
  (6,  'demo_stockroom', 'ORD-2026-005', '2026-03-05', 'delivered', 'CUST-02', 'Lahore Traders',      'sana@lahoretraders.pk',   'Lahore',            'SKU-RICE-25, SKU-OIL-05', 'Basmati Rice 25kg, Cooking Oil 5L', 'Grains, Oils', 5.00, 10, 10800.00),
  (7,  'demo_stockroom', 'ORD-2026-006', '2026-03-22', 'delivered', 'CUST-05', 'Peshawar Grocers',    'zain@peshawargrocers.pk', 'Peshawar',          'SKU-SPICE-01','Biryani Masala 1kg',  'Spices',    8.00,  60, 950.00),
  -- Q2 2026
  (8,  'demo_stockroom', 'ORD-2026-007', '2026-04-10', 'delivered', 'CUST-01', 'Karachi Foods',       'ali@karachifoods.pk',     'Karachi',           'SKU-RICE-25', 'Basmati Rice 25kg',   'Grains',    5.00,  35, 8200.00),
  (9,  'demo_stockroom', 'ORD-2026-008', '2026-04-28', 'delivered', 'CUST-03', 'Islamabad Mart',      'bilal@isbmart.pk',        'Islamabad',         'SKU-OIL-05',  'Cooking Oil 5L',      'Oils',      10.00, 45, 2650.00),
  (10, 'demo_stockroom', 'ORD-2026-009', '2026-05-14', 'delivered', 'CUST-06', 'Faisalabad CashCarry','usman@fsdcc.pk',          'Faisalabad',        'SKU-FLOUR-20','Whole Wheat Flour 20kg','Grains',   5.00,  55, 2950.00),
  (11, 'demo_stockroom', 'ORD-2026-010', '2026-06-03', 'delivered', 'CUST-04', 'Multan Distributors', 'hamza@multandist.pk',     'Multan',            'SKU-TEA-01',  'Black Tea 1kg',       'Beverages', 12.00, 40, 1500.00),
  (12, 'demo_stockroom', 'ORD-2026-011', '2026-06-18', 'cancelled', 'CUST-05', 'Peshawar Grocers',    'zain@peshawargrocers.pk', 'Peshawar',          'SKU-SUGAR-50','Refined Sugar 50kg',  'Grains',    5.00,  10, 7400.00),
  -- Q3 2026 (Karachi Foods moved warehouse -> city updated on new rows only, causing update anomaly!)
  (13, 'demo_stockroom', 'ORD-2026-012', '2026-07-09', 'delivered', 'CUST-01', 'Karachi Foods',       'ali@karachifoods.pk',     'Karachi (Korangi)', 'SKU-RICE-25', 'Basmati Rice 25kg',   'Grains',    5.00,  40, 8500.00),
  (14, 'demo_stockroom', 'ORD-2026-012', '2026-07-09', 'delivered', 'CUST-01', 'Karachi Foods',       'ali@karachifoods.pk',     'Karachi (Korangi)', 'SKU-SPICE-01','Biryani Masala 1kg',  'Spices',    8.00,  80, 980.00),
  (15, 'demo_stockroom', 'ORD-2026-013', '2026-08-15', 'delivered', 'CUST-02', 'Lahore Traders',      'sana@lahoretraders.pk',   'Lahore',            'SKU-OIL-05',  'Cooking Oil 5L',      'Oils',      10.00, 50, 2700.00),
  (16, 'demo_stockroom', 'ORD-2026-014', '2026-09-04', 'delivered', 'CUST-03', 'Islamabad Mart',      'bilal@isbmart.pk',        'Islamabad',         'SKU-RICE-25', 'Basmati Rice 25kg',   'Grains',    5.00,  25, 8500.00),
  -- Second deliberate 1NF violation
  (17, 'demo_stockroom', 'ORD-2026-015', '2026-09-21', 'shipped',   'CUST-06', 'Faisalabad CashCarry','usman@fsdcc.pk',          'Faisalabad',        'SKU-TEA-01, SKU-SPICE-01', 'Black Tea 1kg, Biryani Masala 1kg', 'Beverages, Spices', 12.00, 20, 2480.00),
  -- Q4 2026
  (18, 'demo_stockroom', 'ORD-2026-016', '2026-10-11', 'delivered', 'CUST-01', 'Karachi Foods',       'ali@karachifoods.pk',     'Karachi (Korangi)', 'SKU-SUGAR-50','Refined Sugar 50kg',  'Grains',    5.00,  25, 7600.00),
  (19, 'demo_stockroom', 'ORD-2026-017', '2026-11-02', 'confirmed', 'CUST-02', 'Lahore Traders',      'sana@lahoretraders.pk',   'Lahore',            'SKU-RICE-25', 'Basmati Rice 25kg',   'Grains',    5.00,  30, 8500.00),
  (20, 'demo_stockroom', 'ORD-2026-018', '2026-11-26', 'pending',   'CUST-04', 'Multan Distributors', 'hamza@multandist.pk',     'Multan',            'SKU-OIL-05',  'Cooking Oil 5L',      'Oils',      10.00, 60, 2700.00)
ON CONFLICT (row_id) DO NOTHING;
