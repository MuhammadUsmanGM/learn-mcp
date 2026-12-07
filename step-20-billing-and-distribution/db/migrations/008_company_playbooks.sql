-- Migration 008: Per-company sales playbooks table with forced RLS
-- Stores admin-managed company targets, product terms, and sign-off steps as plain data,
-- rendered into the per-company `company-playbook` MCP skill under cacheScope: "private".
-- Applied to BOTH the shared Neon database and every dedicated enterprise Neon database.

CREATE TABLE IF NOT EXISTS public.company_playbooks (
  org_id TEXT PRIMARY KEY NOT NULL,
  sales_targets TEXT NOT NULL,
  product_terms TEXT NOT NULL,
  sign_off_steps TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

GRANT SELECT, INSERT, UPDATE, DELETE ON public.company_playbooks TO stockroom_connector;
REVOKE TRUNCATE ON public.company_playbooks FROM PUBLIC, stockroom_connector, CURRENT_USER;

ALTER TABLE public.company_playbooks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.company_playbooks FORCE  ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation_company_playbooks ON public.company_playbooks;
CREATE POLICY tenant_isolation_company_playbooks ON public.company_playbooks
  FOR ALL
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
