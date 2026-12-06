-- Migration 009: Bulk order imports and per-row status tracking under forced RLS
-- Supports idempotent queue consumption by (org_id, import_id, row_number).

CREATE TABLE IF NOT EXISTS public.imports (
  org_id TEXT NOT NULL,
  id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('queued', 'processing', 'completed', 'completed_with_errors', 'refused')),
  total_rows INTEGER NOT NULL CHECK (total_rows >= 0),
  rows_done INTEGER NOT NULL DEFAULT 0 CHECK (rows_done >= 0),
  rows_failed INTEGER NOT NULL DEFAULT 0 CHECK (rows_failed >= 0),
  refusal_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (org_id, id)
);

CREATE TABLE IF NOT EXISTS public.import_rows (
  org_id TEXT NOT NULL,
  import_id TEXT NOT NULL,
  row_number INTEGER NOT NULL CHECK (row_number > 0),
  status TEXT NOT NULL CHECK (status IN ('succeeded', 'failed')),
  order_id TEXT,
  error_reason TEXT,
  processed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (org_id, import_id, row_number),
  FOREIGN KEY (org_id, import_id) REFERENCES public.imports (org_id, id) ON DELETE CASCADE
);

ALTER TABLE public.imports ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.imports FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation_imports ON public.imports;
CREATE POLICY tenant_isolation_imports ON public.imports
  FOR ALL USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE public.import_rows ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.import_rows FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation_import_rows ON public.import_rows;
CREATE POLICY tenant_isolation_import_rows ON public.import_rows
  FOR ALL USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

GRANT SELECT, INSERT, UPDATE, DELETE ON public.imports, public.import_rows TO stockroom_connector;
REVOKE TRUNCATE ON public.imports, public.import_rows FROM PUBLIC, stockroom_connector, CURRENT_USER;
