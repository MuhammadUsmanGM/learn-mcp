-- Migration 010: Durable sales report runs and reports under forced RLS
-- Supports idempotent upserts keyed by (org_id, run_id) for Cloudflare Workflows.

CREATE TABLE IF NOT EXISTS public.report_runs (
  org_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  started_by TEXT NOT NULL,
  year INTEGER NOT NULL CHECK (year >= 2000 AND year <= 2100),
  status TEXT NOT NULL CHECK (status IN (
    'queued',
    'running',
    'awaiting_approval',
    'published',
    'refused',
    'failed'
  )),
  current_step TEXT NOT NULL DEFAULT 'queued',
  error_message TEXT,
  refusal_reason TEXT,
  approved_by TEXT,
  approved_at TIMESTAMPTZ,
  published_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (org_id, run_id)
);

CREATE TABLE IF NOT EXISTS public.sales_reports (
  org_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  owner_user_id TEXT NOT NULL,
  year INTEGER NOT NULL CHECK (year >= 2000 AND year <= 2100),
  status TEXT NOT NULL CHECK (status IN ('draft', 'awaiting_approval', 'published', 'refused')),
  total_orders INTEGER NOT NULL DEFAULT 0 CHECK (total_orders >= 0),
  total_revenue_pkr NUMERIC(14, 2) NOT NULL DEFAULT 0,
  by_month JSONB NOT NULL DEFAULT '[]'::jsonb,
  by_product JSONB NOT NULL DEFAULT '[]'::jsonb,
  by_customer JSONB NOT NULL DEFAULT '[]'::jsonb,
  approved_by TEXT,
  published_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (org_id, run_id),
  FOREIGN KEY (org_id, run_id) REFERENCES public.report_runs (org_id, run_id) ON DELETE CASCADE
);

ALTER TABLE public.report_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.report_runs FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation_report_runs ON public.report_runs;
CREATE POLICY tenant_isolation_report_runs ON public.report_runs
  FOR ALL USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE public.sales_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sales_reports FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation_sales_reports ON public.sales_reports;
CREATE POLICY tenant_isolation_sales_reports ON public.sales_reports
  FOR ALL USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

GRANT SELECT, INSERT, UPDATE, DELETE ON public.report_runs, public.sales_reports TO stockroom_connector;
REVOKE TRUNCATE ON public.report_runs, public.sales_reports FROM PUBLIC, stockroom_connector, CURRENT_USER;
