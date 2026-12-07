Live URL: https://learn-mcp-step-21.q19071251.workers.dev/mcp

## Product: Stockroom Inventory

An AI-native multi-tenant inventory and purchasing MCP app for small distributors and cold-chain retailers. Warehouse workers and purchasing managers ask Claude or ChatGPT in plain language and get the right interactive screen (`Stock Table`, `Inventory KPIs`, `Reorder Form`, `Purchase Orders`, or `Plan & Usage`) scoped strictly to their company.

## Architecture

```mermaid
flowchart LR
  Client["Claude / ChatGPT"] -->|"/mcp (OAuth 2.1 + PKCE)"| Worker["Cloudflare Worker (learn-mcp-step-21)"]
  Worker -->|"Auth & Tenants"| D1["D1: learn-mcp-step-21-auth"]
  Worker -->|"KV Cache (org:<id>:settings)"| KV["KV: learn-mcp-step-21-settings"]
  Worker -->|"PO Drafts & Rate Limits"| DOUser["DO: UserState (org:<id>:user:<uid>)"]
  Worker -->|"Monthly Quotas"| DOBill["DO: CompanyBilling (org:<id>)"]
  Worker -->|"forTenant() + Forced RLS"| Neon["Neon Postgres (step-21)"]
  Worker -->|"bge-m3 Embeddings"| AI["Workers AI"]
```

## Core & Justified Extras

### Core Implemented
- **Remote server & tools:** `get_inventory_kpis`, `list_inventory_products`, `list_suppliers`, `list_purchase_orders`, `open_reorder_form`, `add_to_po_draft`, `create_purchase_order`, `adjust_stock`, `get_my_plan`, `upgrade_plan`, `get_company_settings`, `update_company_settings`, `list_audit_logs`, `list_my_companies`, `list_company_members`, `invite_member`, `remove_member`.
- **Sign-in & multi-tenancy:** Better Auth + D1 (`learn-mcp-step-21-auth`) with organization roles, tenant-scoped KV/DO keys, and forced RLS in Neon (`db/migrations/014_inventory.sql`).
- **Generative UI widgets:** `ui://stockroom-inv/stock-table.html`, `reorder-form.html`, `po-card.html`, `inv-kpi-card.html`, and `ui://stockroom/plan-card.html`.
- **Security, observability, CI & pricing:** Sealed `confirmToken` on `create_purchase_order` and negative `adjust_stock`, `frameUntrustedText` on PO notes, audit logs, `check:arch`, CI workflow ([../.github/workflows/step-21-ci.yml](../.github/workflows/step-21-ci.yml)), and [CLIENT.md](./CLIENT.md).

### Extras Added (Justified)
1. **Search by meaning (`search_supplier_policies` via pgvector):**
   - *Need:* Staff ask natural-language questions about cold-chain damage and supplier return rules.
   - *Why simpler isn't enough:* SQL `LIKE` misses synonyms and fails to cite exact `(documentId, line)` or abstain safely.
   - *Running cost:* < \$0.20/mo per active company on Workers AI `bge-m3`.
   - *Fallback:* Returns plain-text abstention when undocumented.
2. **Know-how (`weekly-reorder-review` + `company-playbook` Skills over MCP):**
   - *Need:* Standardizes weekly low-stock reviews and enforces company-specific reorder rules.
   - *Fallback:* `get_reorder_playbook` plain tool for clients without Skills over MCP.
   - *Running cost:* \$0 (bundled markdown + existing KV/Neon).
3. **Consistent per-user & per-company state (`UserState` + `CompanyBilling` Durable Objects):**
   - *Need:* Multi-turn PO drafts must never be lost, and concurrent calls must not bypass monthly plan limits.
   - *Why simpler isn't enough:* KV is eventually consistent; in-memory Worker state resets between requests.
   - *Running cost:* ~\$0.15/million requests on Durable Objects SQLite.

### Extras Left Out (Why Not Needed in v1)
- **Company SSO:** Target small distributors (<20 staff) use email/OAuth sign-in without an enterprise IdP.
- **Dedicated Neon DB:** Shared Neon tables with forced RLS already isolate small distributors at < \$3/mo; dedicated tier stays behind `forTenant` if an enterprise client later requests it.
- **Queues, Workflows, Tasks & Events:** Current stock adjustments and single-supplier POs complete in <200ms without long-running background jobs.
- **Public Directory Listing:** Distributed as a private custom connector to each client's workspace in v1.

## Setup Steps for a New Client

1. `npm install && npm run db:migrate:remote`
2. Set `BETTER_AUTH_SECRET`, `REQUEST_STATE_SECRET`, `STRIPE_SECRET_KEY`, and `STRIPE_WEBHOOK_SECRET` via `wrangler secret put`.
3. `npm run deploy` and connect `https://learn-mcp-step-21.q19071251.workers.dev/mcp` in Claude and ChatGPT.

## 3-Minute Demo Script

1. **0:00–1:00:** Ask *"Give me an executive overview of our inventory value and low-stock alerts"* -> shows `Stockroom Inventory KPIs` widget.
2. **1:00–2:00:** Ask *"Which SKUs are below their reorder point right now?"* -> shows `Stock Table` with `REORDER` badges.
3. **2:00–3:00:** Ask *"Open the reorder form"* and *"Show all open purchase orders"* -> shows `Reorder Form` and `Purchase Orders` card.

## Verification

- `npm run check:arch`: PASSED (all 5 boundary rules satisfied).
- `npm run typecheck`: PASSED (`wrangler types && tsc`, 0 errors).
- `npm test`: PASSED (7 test files, `36/36` tests passed, including `test/inventory/inventory.spec.ts` cross-tenant isolation, `test/tenancy/isolation.spec.ts`, and `test/billing/billing.spec.ts`).
- `npm run eval:retrieval`: PASSED (`10/10` policy top-3, `2/2` abstentions, `3/3` hybrid product-code top-1).
- `npm run eval:capstone`: PASSED (`25/25` worker & manager prompts mapped to registered tools & widgets).
- Cross-client testing in **Claude** (`claude.png`, `claude-2.png`, `claude-3.png`) and **ChatGPT** (`chatgpt.png` through `chatgpt-6.png`): verified 4 distinct screens chosen from intent (`Stockroom Inventory KPIs`, `Stockroom Inventory` Stock Table with `REORDER` badges, `Purchase Orders` card, and `Reorder / Purchase Order Form`) plus the `weekly-reorder-review` playbook via `get_reorder_playbook` on `https://learn-mcp-step-21.q19071251.workers.dev/mcp`.

## Pricing & Service Offer ("Sell the work, not the software")

Instead of selling raw software licenses, I would sell a **Weekly Reorder & Stockout-Prevention Service** first to regional cold-chain pharmacy and medical-supply distributors (10–30 warehouse staff, \$49/mo base platform + **\$150/month** managed service or **\$15 per completed supplier reorder cycle**). They pay for zero stockouts on critical vaccines and sensors rather than for another dashboard to learn.

## In My Words

Stockroom Inventory is a complete, multi-tenant AI-native app built from a client brief. Warehouse staff and managers ask Claude or ChatGPT what needs reordering, see the right interactive table, KPI card, purchase-order card, or reorder form, and confirm every spend before it happens—all isolated per company and ready for client handover.

## Reflection

- **What I learned:** how to turn a real client brief into a lean multi-tenant MCP architecture, justify every extra technology by client need and running cost, and deliver four intent-driven widgets that work identically in Claude and ChatGPT.
- **What was hard and how I got past it:** Keeping the capstone focused instead of pulling in every earlier feature, so I kept only pgvector policy search, Skills over MCP (with a plain-tool fallback), and Durable Object drafts/quotas, and proved isolation with cross-tenant tests.
- **What I will learn next on my own:** how to prepare for the CCDV-F and PCDV-F Connector exams by mapping every domain objective back to this codebase and drilling fault scenarios without AI.
