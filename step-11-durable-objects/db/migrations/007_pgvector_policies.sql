-- Migration 007: pgvector Extension, Policy Passages, and Product Descriptions
-- Keeps search by meaning inside the same Neon Postgres database and under the
-- same forced Row-Level Security (RLS) as every other business table.
-- Applied to BOTH the shared Neon database and every dedicated enterprise Neon database.

CREATE EXTENSION IF NOT EXISTS vector;

-- 1. Policy documents metadata (composite PK with org_id)
CREATE TABLE IF NOT EXISTS public.policy_documents (
  org_id TEXT NOT NULL,
  document_id TEXT NOT NULL,
  title TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (org_id, document_id)
);

-- 2. Policy passages: one row per rule with document_id, line, content, and 1,024-dim bge-m3 embedding
CREATE TABLE IF NOT EXISTS public.policy_passages (
  org_id TEXT NOT NULL,
  document_id TEXT NOT NULL,
  line INTEGER NOT NULL CHECK (line > 0),
  content TEXT NOT NULL,
  embedding vector(1024) NOT NULL,
  PRIMARY KEY (org_id, document_id, line),
  FOREIGN KEY (org_id, document_id)
    REFERENCES public.policy_documents (org_id, document_id)
    ON DELETE CASCADE
);

-- 3. Product descriptions + 1,024-dim embeddings for semantic and hybrid product search
ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS description TEXT;

ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS description_embedding vector(1024);

-- Backfill one plain-sentence description per sample product across existing orgs.
-- Because public.products has FORCE ROW LEVEL SECURITY, temporarily disable RLS
-- inside this owner-only migration transaction and immediately re-enable + force it.
ALTER TABLE public.products DISABLE ROW LEVEL SECURITY;

UPDATE public.products
SET description = CASE sku
  WHEN 'SKU-RICE-25' THEN
    'Long-grain aged Basmati rice packed in 25kg woven wholesale sacks for restaurants and retail grocers.'
  WHEN 'SKU-OIL-05' THEN
    'Refined vegetable cooking oil in 5-liter food-grade jerry cans suitable for commercial kitchens and retail shelves.'
  WHEN 'SKU-FLOUR-20' THEN
    'Stone-milled whole wheat chakki flour in 20kg moisture-resistant bags for bakeries and supermarkets.'
  WHEN 'SKU-TEA-01' THEN
    'Strong Kenyan-blend black loose-leaf tea in 1kg foil-sealed packs for tea stalls, cafes, and grocery stores.'
  WHEN 'SKU-SUGAR-50' THEN
    'Fine white refined cane sugar in 50kg bulk polypropylene sacks for confectioners and wholesale distributors.'
  WHEN 'SKU-SPICE-01' THEN
    'Aromatic whole-ground biryani masala spice blend in 1kg resealable pouches for caterers and food retailers.'
  WHEN 'SKU-COLD-50' THEN
    'Insulated 50-liter cold-chain transport crate with phase-change gel packs for keeping vaccines and perishables refrigerated between 2C and 8C.'
  ELSE
    COALESCE(description, name || ' wholesale catalog item supplied by Stockroom.')
END
WHERE description IS NULL;

-- Add a cold-storage catalog product for every existing org that has a category,
-- so semantic queries like "something for keeping vaccines cold" have a realistic match.
ALTER TABLE public.categories DISABLE ROW LEVEL SECURITY;

INSERT INTO public.categories (org_id, id, name, tax_rate_pct)
SELECT DISTINCT org_id, 'CAT-COLD', 'Cold Chain', 12.00
FROM public.products
ON CONFLICT (org_id, id) DO NOTHING;

INSERT INTO public.products (org_id, id, category_id, sku, name, catalog_price_pkr, description)
SELECT DISTINCT
  org_id,
  'SKU-COLD-50',
  'CAT-COLD',
  'SKU-COLD-50',
  'Cold-Chain Insulated Crate 50L',
  18500.00,
  'Insulated 50-liter cold-chain transport crate with phase-change gel packs for keeping vaccines and perishables refrigerated between 2C and 8C.'
FROM public.products
ON CONFLICT (org_id, id) DO UPDATE
SET description = EXCLUDED.description
WHERE public.products.description IS NULL;

ALTER TABLE public.categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.categories FORCE  ROW LEVEL SECURITY;

ALTER TABLE public.products ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.products FORCE  ROW LEVEL SECURITY;

-- 4. Least-privilege grants to stockroom_connector (no DDL, no TRUNCATE)
GRANT SELECT, INSERT, UPDATE, DELETE ON
  public.policy_documents,
  public.policy_passages
TO stockroom_connector;

REVOKE TRUNCATE ON
  public.policy_documents,
  public.policy_passages
FROM PUBLIC, stockroom_connector, CURRENT_USER;

-- 5. Enable AND Force Row-Level Security on both new tables (USING + WITH CHECK)
ALTER TABLE public.policy_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.policy_documents FORCE  ROW LEVEL SECURITY;

ALTER TABLE public.policy_passages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.policy_passages FORCE  ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation_policy_documents ON public.policy_documents;
CREATE POLICY tenant_isolation_policy_documents ON public.policy_documents
  FOR ALL
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

DROP POLICY IF EXISTS tenant_isolation_policy_passages ON public.policy_passages;
CREATE POLICY tenant_isolation_policy_passages ON public.policy_passages
  FOR ALL
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- 6. Indexes: B-tree on org_id, HNSW cosine vector indexes, and GIN full-text index for hybrid product search
CREATE INDEX IF NOT EXISTS idx_policy_passages_org
  ON public.policy_passages (org_id, document_id);

CREATE INDEX IF NOT EXISTS idx_policy_passages_embedding_hnsw
  ON public.policy_passages
  USING hnsw (embedding vector_cosine_ops)
  WITH (m = 16, ef_construction = 64);

CREATE INDEX IF NOT EXISTS idx_products_description_embedding_hnsw
  ON public.products
  USING hnsw (description_embedding vector_cosine_ops)
  WITH (m = 16, ef_construction = 64);

CREATE INDEX IF NOT EXISTS idx_products_search_fts
  ON public.products
  USING gin (
    to_tsvector(
      'english',
      COALESCE(sku, '') || ' ' || COALESCE(name, '') || ' ' || COALESCE(description, '')
    )
  );
