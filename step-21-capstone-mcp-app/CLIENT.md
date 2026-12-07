# Client Handover & Validation — Stockroom Inventory

## 1. Discovery Notes (30-Minute Interview)

- **Client:** Al-Noor Cold-Chain Pharmacy & Distributors (12 warehouse staff, 2 purchasing managers, Lahore).
- **Current pain:** Stock counts live in scattered spreadsheets; managers spend 2 hours every Monday checking which vaccine boxes and temp loggers are below reorder point and emailing suppliers.
- **What they asked for:** Ask Claude or ChatGPT *"what needs reordering this week?"*, see a clear table or KPI card, draft a purchase order over a few messages, confirm before spend, and check supplier return/damage rules with citations.

## 2. One-Page Proposal

- **In Scope:** Multi-tenant remote MCP server (`learn-mcp-step-21`), OAuth login with staff/admin roles, 4 intent-driven MCP Apps widgets (`Stock Table`, `Inventory KPIs`, `Reorder Form`, `Purchase Orders`), sealed confirmation on PO creation and stock write-offs, pgvector supplier policy search, `weekly-reorder-review` skill + `get_reorder_playbook` fallback, and per-company Durable Object usage quotas.
- **Out of Scope (v1):** Warehouse barcode scanner hardware integration, automated ERP invoice sync, and live email/SMS supplier dispatch (deferred to v2).

## 3. Pricing & Running Costs

- **Proposed Price:** **\$49/month** per distributor (Pro, 1,500 calls/mo) or **\$149/month** (Team, 10,000 calls/mo).
- **Estimated Running Costs per Active Tenant:** Cloudflare Workers + Durable Objects + D1 + KV (~$\$0.50\text{–}\$2.00$/mo), Neon Postgres shared tier (~$\$1.00\text{–}\$3.00$/mo amortized), Workers AI embeddings (< $\$0.20$/mo) = **< \$6/mo COGS**, leaving > 85% gross margin.

## 4. Live Demo Feedback

- Warehouse staff liked filtering low-stock items directly in the `Stock Table` widget and adding lines to a PO draft across messages without losing progress.
- Manager requested a clear confirmation step before submitting a PO or writing off damaged stock (`confirmToken` flow added).

## 5. Five Client Acceptance Tests

1. **"Show me which cold-chain items are low in stock without mixing up another branch's warehouse."** — **PASSED** (`list_inventory_products` with `lowStockOnly: true` renders `Stock Table` scoped to caller's `org_id`).
2. **"Give me a quick KPI card of total stock value and open POs."** — **PASSED** (`get_inventory_kpis` renders `Stockroom Inventory KPIs` widget).
3. **"Let me build a PO draft across two messages and confirm before submitting."** — **PASSED** (`add_to_po_draft` persists in `UserState` DO; `create_purchase_order` requires sealed `confirmToken`).
4. **"Make sure a staff member cannot alter another company's supplier or PO."** — **PASSED** (`test/inventory/inventory.spec.ts` proves cross-tenant supplier/PO rejection).
5. **"Give us a fallback if our AI client doesn't support MCP Skills yet."** — **PASSED** (`get_reorder_playbook` returns the `weekly-reorder-review` playbook over standard `tools/call`).
