Live MCP URL: https://learn-mcp-step-06.muhammadusmangm.workers.dev/mcp

# Step 06: Production Data Tools on Neon (Hyperdrive, Writes, and Forced RLS) — Notes

## Setup, Migrate, Hyperdrive, and Deploy

1. In Neon Console, branch `step-06` from `step-05` (and set expiration to **Never expire**).
2. Apply migration `005_rls_and_connector_role.sql` on the `step-06` branch, and set a strong password for `stockroom_connector`:
   ```sql
   ALTER ROLE stockroom_connector WITH PASSWORD '<strong-password>';
   ```
   Verify `rolbypassrls = false`:
   ```sql
   SELECT rolname, rolbypassrls, rolsuper FROM pg_roles WHERE rolname = 'stockroom_connector';
   ```
3. Create Step 06's own D1 database and Hyperdrive config (with **query caching OFF** so cached results can never cross tenants):
   ```bash
   nvm use && cd step-06-neon-production
   npx wrangler d1 create learn-mcp-step-06-auth
   npx wrangler hyperdrive create learn-mcp-step-06-db \
     --connection-string="postgresql://stockroom_connector:<password>@<step-06-host>/neondb?sslmode=require" \
     --caching-disabled
   ```
4. Apply D1 auth migrations, set `BETTER_AUTH_SECRET`, and deploy:
   ```bash
   npm run db:migrate:remote
   openssl rand -base64 32
   npx wrangler secret put BETTER_AUTH_SECRET
   npm run deploy
   ```

## Defense-in-Depth Security & Planted-Bug Checks
- **Why Hyperdrive query caching MUST be off:** Hyperdrive caches by SQL text and parameters without knowing the transaction-local `app.tenant_id` setting; enabling caching could hand Company A's cached rows to Company B.
- **Why `forTenant` uses `set_config('app.tenant_id', $1, true)` inside a transaction:** Setting `is_local = true` scopes `app.tenant_id` strictly to the current transaction, so when Hyperdrive returns the connection to its pool, the next company never inherits the previous tenant ID.
- **Which check catches which bug:**
  - **Data matrix + RLS check** catches (1) a policy with `WITH CHECK (true)` (allows cross-tenant inserts) and (2) a query executed outside `forTenant` (sees 0 rows because RLS fails closed when `app.tenant_id` is null).
  - **Static query audit (`test/server.spec.ts`)** catches (3) a business SQL query missing an explicit `WHERE org_id = $1` filter, which a runtime data matrix alone cannot catch because forced RLS still hides other companies' rows.
- **Additional Lesson 19.10 gaps closed:** Identical `"not found"` errors on `create_order` whether a customer/product is missing or belongs to another company; `REVOKE TRUNCATE` on all roles; `NOBYPASSRLS` on `stockroom_connector`; no row data in logs or errors.

## Test Prompts (Claude & ChatGPT)
1. *"Show me the first 5 sales orders, then fetch the next page using the cursor."*
2. *"Give me a sales summary grouped by product and by customer."*
3. *"Create a new order for customer CUST-01 with 5 units of SKU-RICE-25 and 10 units of SKU-OIL-05, then list the latest orders to confirm it was saved."*

## In My Words
Lets sales team browse orders, see sales totals by month, product or customer, and record a new order just by asking AI assistant. It still answers common business questions from company's database, so everyday sales work happens in one chat.

## Reflection
- **What I learned:** How to move from read-only queries to production data tools like paginated order lists, compact sales summaries, and creating an order with its items in a single transaction.
- **What was hard and how I got past it:** Keeping each company's data separate even if a query has a bug, so added forced row-level security and set the company inside each transaction from the signed-in token.
- **What I will learn next on my own:** To allow authenticated users from any company to use the data tools for their own data, and to enhance security by enforcing stricter row-level permissions and session management.
