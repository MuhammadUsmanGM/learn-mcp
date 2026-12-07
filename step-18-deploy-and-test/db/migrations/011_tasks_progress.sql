-- Migration 011: MCP Tasks progress, input_required elicitation, and cancellation support

ALTER TABLE public.report_runs
  ADD COLUMN IF NOT EXISTS months INTEGER NOT NULL DEFAULT 12 CHECK (months >= 1 AND months <= 36),
  ADD COLUMN IF NOT EXISTS progress_percent INTEGER NOT NULL DEFAULT 0 CHECK (progress_percent >= 0 AND progress_percent <= 100),
  ADD COLUMN IF NOT EXISTS progress_message TEXT,
  ADD COLUMN IF NOT EXISTS input_required_payload JSONB;

ALTER TABLE public.report_runs
  DROP CONSTRAINT IF EXISTS report_runs_status_check;

ALTER TABLE public.report_runs
  ADD CONSTRAINT report_runs_status_check CHECK (status IN (
    'queued',
    'running',
    'input_required',
    'awaiting_approval',
    'published',
    'refused',
    'failed',
    'cancelled'
  ));

ALTER TABLE public.sales_reports
  DROP CONSTRAINT IF EXISTS sales_reports_status_check;

ALTER TABLE public.sales_reports
  ADD CONSTRAINT sales_reports_status_check CHECK (status IN (
    'draft',
    'awaiting_approval',
    'published',
    'refused',
    'cancelled'
  ));
