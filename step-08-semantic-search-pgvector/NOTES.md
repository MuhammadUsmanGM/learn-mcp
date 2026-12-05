Live URL: https://learn-mcp-step-08.muhammadusmangm.workers.dev/mcp

# Step 08 Notes — Search by Meaning with pgvector: Answers That Cite or Abstain

## What I Built

- **pgvector migration under forced RLS (`db/migrations/007_pgvector_policies.sql`):** Enabled `vector` inside the same Neon Postgres databases (shared `step-08` branch and dedicated enterprise `step-08` branch), created `public.policy_documents` and `public.policy_passages` (`org_id`, `document_id`, `line`, `content`, `embedding vector(1024)`), added `description` and `description_embedding vector(1024)` to `public.products` (plus `SKU-COLD-50` for cold-chain storage), forced RLS (`USING` + `WITH CHECK`) with least-privilege `stockroom_connector` grants and `TRUNCATE` revoked, and added HNSW cosine (`m = 16, ef_construction = 64`) and GIN full-text indexes.
- **Embeddings & deterministic test embedder (`src/embeddings.ts`, `scripts/embed.ts`):** Added the `AI` binding (`@cf/baai/bge-m3`, 1,024 dimensions) with strict dimension validation that fails loudly on any mismatch, plus an offline deterministic 1,024-dim embedder (`EMBEDDER_MODE=deterministic`, `remoteBindings: false` in `vitest.config.ts`) so tests and CI need no network and no Cloudflare login. Local embedding scripts read `WORKERS_AI_API_TOKEN` from git-ignored `.dev.vars` (never `CLOUDFLARE_API_TOKEN`).
- **Cited search, hybrid product search & admin document indexing (`src/retrieval.ts`, `src/server.ts`):**
  - `search_sales_policy` (read-only): embeds the question with `bge-m3`, queries only the signed-in company's passages inside `forTenant(env, ctx, ...)` (forced RLS + explicit `org_id` filter), returns up to 3 passages with `documentId`, `line`, and cosine `similarity`, or returns `abstained: true` below threshold (`0.50`) instructing the model to say the policies don't cover it.
  - `find_products` (read-only): hybrid search combining pgvector cosine similarity on `products.description_embedding` with exact SKU and PostgreSQL full-text search so both meaning queries ("something for keeping vaccines cold") and exact SKU codes (`SKU-RICE-25`) rank cleanly.
  - `add_policy_document` (admin-only): validates role (`403` for members) and document size/passage limits, splits into one passage per rule, embeds via `env.AI`, and replaces the previous version of that document in one transaction.
- **Retrieval evaluation & CI (`evals/retrieval.json`, `scripts/eval-retrieval.ts`, `.github/workflows/step-08-ci.yml`):** 12 policy questions (6 per company: 5 answerable with expected `documentId` + `line`, 1 off-topic expecting `abstain`) plus 3 product-code and 2 product-meaning checks.

## Retrieval Evaluation & Threshold Tuning

- **Chosen similarity threshold (`bge-m3`):** **`0.50`** (`DEFAULT_POLICY_THRESHOLD = 0.50`, tuned between the highest off-topic score `0.4094` and the lowest expected match score `0.6395` — a clean `0.23` margin).
- **Live `@cf/baai/bge-m3` run (`npm run eval:retrieval:live`):**
  - Found in top 3: **10 / 10** (100% — all 10 ranked #1)
  - Correct abstentions: **2 / 2** (100% — off-topic best similarities `0.4094` and `0.3728` < `0.50`)
  - Product-code checks (`SKU-RICE-25`, `SKU-COLD-50`, `SKU-SPICE-01`): semantic-only scored `0.447–0.534` (borderline), hybrid scored **3 / 3 at `1.000`**
  - Product-meaning checks: **2 / 2** (`SKU-COLD-50` at `0.656`, `SKU-FLOUR-20` at `0.657`)
- **CI offline deterministic run (`npm run eval:retrieval`, zero network):**
  - Found in top 3: **10 / 10**, Abstentions: **2 / 2** (threshold `0.25`, margin `0.5043` vs `0.1338`), Product-code hybrid: **3 / 3** (vs 1/3 semantic-only), Product-meaning: **2 / 2**.

## Indexes (`EXPLAIN`) & Cost Estimate

- **HNSW index & `EXPLAIN`:** At small table sizes (dozens to a few thousand passages), Postgres's planner chooses a **Sequential Scan** (`Seq Scan on policy_passages`) because scanning a few pages in memory is exact and completes in < 5 ms. The HNSW index (`idx_policy_passages_embedding_hnsw`, `m = 16, ef_construction = 64`) begins to pay off around 5,000–10,000+ passages per table.
- **Estimated storage & Workers AI cost per 1,000 passages:**
  - Storage: `1,024 × 4 bytes = 4 KB` raw vector per passage (~4 MB/1,000 passages), or **~10–14 MB per 1,000 passages** including row text, metadata, and HNSW index overhead.
  - Workers AI (`@cf/baai/bge-m3`): ~40 tokens/passage (~40,000 tokens per 1,000 passages), well inside Cloudflare's **10,000 free Neurons/day** allowance (~$0.0005 even beyond the free tier).

## Verification

- `npm run typecheck` (`wrangler types && tsc`): passed with 0 errors.
- `npm test` (`vitest run` with `remoteBindings: false`): **13 / 13** tests passed (`test/tenancy/isolation.spec.ts` 7/7 + `test/retrieval/retrieval.spec.ts` 6/6, including cross-tenant passage isolation proof).
- `npm run eval:retrieval` (CI gate) and `npm run eval:retrieval:live` (`@cf/baai/bge-m3`): both passed 10/10 + 2/2.
- Deployed to Cloudflare Workers: `https://learn-mcp-step-08.muhammadusmangm.workers.dev/mcp`.
- Tested in **Claude** (`claude.png` — cited 8% discount cap on shared tier `org_141c6ec930e9`, `claude-2.png` — abstention at `0.3716 < 0.50`) and **ChatGPT** (`chatgpt.png` — cited 15% discount cap on dedicated enterprise tier `org_cecb8f981f90`, `chatgpt-2.png` — abstention on parental leave).

## In My Words

Stockroom now lets team ask questions about company rules in everyday words and get answers with the exact policy line cited, or an honest "not covered" when there's no match. It can also search products by description, alongside handling orders, sales reports and company settings for each business separately.

## Reflection

- **What I learned:** To search by meaning with pgvector and embeddings, so the assistant can find the right policy rule, cite its source and keep each company's documents separate.
- **What was hard and how I got past it:** Setting the right similarity threshold was tricky too low and it hallucinates, too high and it refuses safe answers so I tuned it between off-topic and expected matches and added hybrid product search to keep exact SKUs fast.
- **What I will learn next on my own:** How to measure search quality with test questions, tune the threshold and combine keyword search with semantic search.
