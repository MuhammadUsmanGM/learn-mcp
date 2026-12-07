-- Migration 014: Stockroom Inventory 3NF Schema + Forced RLS
-- Products, Suppliers, Stock Movements, Purchase Orders, PO Items, and Supplier Policy Passages.

CREATE TABLE IF NOT EXISTS public.inv_suppliers (
  id TEXT NOT NULL,
  org_id TEXT NOT NULL,
  name TEXT NOT NULL,
  lead_time_days INTEGER NOT NULL DEFAULT 3,
  payment_terms TEXT NOT NULL DEFAULT 'Net 15',
  PRIMARY KEY (org_id, id)
);

CREATE TABLE IF NOT EXISTS public.inv_products (
  id TEXT NOT NULL,
  org_id TEXT NOT NULL,
  sku TEXT NOT NULL,
  name TEXT NOT NULL,
  category TEXT NOT NULL,
  unit_cost_pkr NUMERIC(12, 2) NOT NULL,
  qty_on_hand INTEGER NOT NULL DEFAULT 0,
  reorder_point INTEGER NOT NULL DEFAULT 10,
  preferred_supplier_id TEXT NOT NULL,
  PRIMARY KEY (org_id, id),
  UNIQUE (org_id, sku),
  FOREIGN KEY (org_id, preferred_supplier_id) REFERENCES public.inv_suppliers(org_id, id)
);

CREATE TABLE IF NOT EXISTS public.inv_stock_movements (
  id TEXT NOT NULL,
  org_id TEXT NOT NULL,
  product_id TEXT NOT NULL,
  delta INTEGER NOT NULL,
  reason TEXT NOT NULL,
  created_by_user_id TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (org_id, id),
  FOREIGN KEY (org_id, product_id) REFERENCES public.inv_products(org_id, id)
);

CREATE TABLE IF NOT EXISTS public.inv_purchase_orders (
  id TEXT NOT NULL,
  org_id TEXT NOT NULL,
  supplier_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft',
  notes TEXT,
  created_by_user_id TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (org_id, id),
  FOREIGN KEY (org_id, supplier_id) REFERENCES public.inv_suppliers(org_id, id)
);

CREATE TABLE IF NOT EXISTS public.inv_po_items (
  org_id TEXT NOT NULL,
  po_id TEXT NOT NULL,
  product_id TEXT NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  unit_cost_pkr NUMERIC(12, 2) NOT NULL,
  PRIMARY KEY (org_id, po_id, product_id),
  FOREIGN KEY (org_id, po_id) REFERENCES public.inv_purchase_orders(org_id, id),
  FOREIGN KEY (org_id, product_id) REFERENCES public.inv_products(org_id, id)
);

DO $$
DECLARE
  tbl TEXT;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'inv_suppliers',
    'inv_products',
    'inv_stock_movements',
    'inv_purchase_orders',
    'inv_po_items'
  ]
  LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', tbl);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', tbl);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', tbl || '_tenant_isolation', tbl);
    EXECUTE format(
      'CREATE POLICY %I ON public.%I FOR ALL USING (org_id = current_setting(''app.tenant_id'', true)) WITH CHECK (org_id = current_setting(''app.tenant_id'', true))',
      tbl || '_tenant_isolation',
      tbl
    );
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON public.%I TO stockroom_connector', tbl);
  END LOOP;
END
$$;
