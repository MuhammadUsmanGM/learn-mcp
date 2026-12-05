# Multi-Tenancy Architecture & Decision Record (`step-07-multi-tenancy`)

## 1. Isolation Models Compared

| Dimension | Shared Schema + Forced RLS (Pool) | Schema per Tenant (Bridge) | Database / Neon Project per Tenant (Silo) |
| --- | --- | --- | --- |
| **Isolation strength** | Logical isolation enforced by Postgres `ENABLE` + `FORCE ROW LEVEL SECURITY` with a `NOBYPASSRLS` role (`stockroom_connector`) and transaction-local `set_config('app.tenant_id', $1, true)`. | Stronger namespace separation (`tenant_a.sales_orders`), but still shares the same Postgres instance, CPU, memory, and catalog. | Strongest physical/project isolation: separate Neon project, separate compute, separate storage, separate credentials, and separate Hyperdrive config. |
| **Cost at scale** | Lowest marginal cost per distributor (hundreds of small distributors share one Neon branch and one Hyperdrive config). | Moderate cost, but Postgres catalog bloat degrades planning/VACUUM once tenant counts reach hundreds or thousands. | Highest per-tenant cost (separate Neon project + Hyperdrive config per enterprise customer), justified only on an enterprise plan. |
| **Migrations** | One migration run updates all shared-tier tenants atomically. | Must loop migrations across every schema; partial failures leave schemas out of sync. | Must run numbered migrations across the shared database and every dedicated database via `npm run pg:migrate:all`. |
| **Noisy neighbours** | Shared compute and I/O; mitigated by per-company limits and moving heavy tenants to the dedicated tier. | Still shares compute and connection pools on the same database instance. | Fully isolated compute and storage — one enterprise customer's bulk load cannot slow shared distributors. |
| **Backups & restore** | Point-in-time restore affects the shared database; per-tenant restore requires filtering or branching. | Per-schema `pg_dump` / restore is possible but brittle with shared extensions. | Independent per-tenant backup, retention, and point-in-time restore. |
| **Compliance & enterprise ask** | Meets standard SaaS isolation; may not satisfy strict contractual "own database" clauses. | Rarely satisfies strict enterprise legal requirements for physical separation. | Satisfies enterprise compliance and contractual requirements for a dedicated database and independent credentials. |

## 2. Decision for Stockroom

Stockroom adopts a **hybrid pool + silo model** behind a single deployment and a single tenant router:

1. **Default tier (`shared`):** Small distributors share tables in the main Neon Postgres database behind Hyperdrive (`DB`, query caching disabled), protected by **forced RLS** (`ENABLE` + `FORCE`, `USING` + `WITH CHECK`, `REVOKE TRUNCATE`, `NOBYPASSRLS` role `stockroom_connector`) plus explicit `WHERE org_id = $1` predicates.
2. **Enterprise tier (`dedicated`):** Large retailers that require their own database get a **dedicated Neon project** behind its own Hyperdrive config (`DB_DEDICATED`, query caching disabled), running the exact same numbered migrations (`001`–`006`) applied via `npm run pg:migrate:all`.
3. **Opaque to tool code:** `src/tenant.ts` resolves `TenantContext` (`{ orgId, userId, role, tier, dbBinding, email, requestId }`) once per request from the verified OAuth token + live D1 membership and `tenants` table. `src/db.ts` (`resolveTenantHyperdrive` + `forTenant`) routes to `DB` or `DB_DEDICATED`. No tool handler inspects which tier it runs on.

## 3. Data Touchpoints & Tenant Scoping Map

| Surface | How Tenant Context Is Applied |
| --- | --- |
| **OAuth token (`src/auth.ts`, `src/index.ts`)** | `org_id` is bound at connect time (via `/consent` company picker for multi-company users) and verified on every `/mcp` call against live D1 `member` + `tenants` tables. |
| **Postgres tools (`list_orders`, `get_sales_summary`, `create_order`, `describe_schema`, `answer_business_question`, `compare_designs`, `get_company_settings`, `update_company_settings`)** | Every call goes through `forTenant(env, ctx, ...)` → `resolveTenantHyperdrive` → `BEGIN ISOLATION LEVEL READ COMMITTED` → `SELECT set_config('app.tenant_id', $1, true)`. No tool accepts `org_id`, `user_id`, or SQL. |
| **Workers KV (`SETTINGS_CACHE`)** | Every key is built with `tenantKey(ctx, "settings")` → `org:<orgId>:settings`. Cleared on `update_company_settings`. |
| **Durable Objects (Steps 11+)** | Named exclusively via `tenantObjectName(ctx, suffix?)` → `org:<orgId>:user:<userId>`. |
| **Queues, Workflows, Tasks, Events (Steps 12–15)** | Carry `TenantEnvelope` (`{ orgId, userId, requestId }`) built by `createTenantEnvelope(ctx)`, with live membership/role re-checked before side effects. |
| **Company membership (`list_my_companies`, `list_company_members`, `invite_member`, `remove_member`)** | Scoped to `ctx.orgId` in D1; admin tools enforce `ctx.role === "admin"` and return clear `403` errors to members. No `switch_company` tool exists — users reconnect to choose another company. |

## 4. Invitation Email Limitation

This server does **not** send outbound email. When an admin calls `invite_member`, the server writes a 7-day `pending` invitation row to D1 and returns an `/accept-invite?id=<invitationId>` link. Because no email verification message is sent, `/api/accept-invite` requires an active signed-in session whose account email **exactly matches** the invited email address (case-insensitive); any other user attempting to accept the link receives HTTP `403`.

## 5. Cross-Tenant Test Results (`npm test`)

Automated suite: `test/tenancy/isolation.spec.ts` (Vitest + `@cloudflare/vitest-plugin` in the Workers runtime).

- **Tenant helpers (`tenantKey`, `tenantObjectName`, `createTenantEnvelope`):** Passed — disjoint keys/names per company; rejects empty or `:`-injected segments.
- **Tenant router (`resolveTenantHyperdrive`):** Passed — shared-tier Company A routes to `env.DB`; dedicated-tier Company B routes to `env.DB_DEDICATED` with distinct connection strings.
- **KV settings isolation:** Passed — Company A (`PKR`) and Company B (`USD`) read only their own `org:<orgId>:settings` entry.
- **Unauthorized company switch (`/api/select-company`):** Passed — Company A user attempting to select Company B receives HTTP `403`.
- **Role enforcement, invite hijack, demotion, and removal:** Passed — Company B user trying to accept Company A's invite gets `403`; member calling `update_company_settings` / `invite_member` gets `Forbidden (403)`; demoting an admin takes effect on the next call; removing a member via `remove_member` causes their existing token to return HTTP `403` (`access_denied`) immediately on the next `/mcp` call.
- **Architecture & forced-RLS audit:** Passed — zero tools accept `orgId`/`userId`/`sql`, no `switch_company` tool exists, tool layer never references `DB_DEDICATED`, `forTenant` sets `app.tenant_id` transaction-locally, and all 7 tenant tables have `ENABLE` + `FORCE ROW LEVEL SECURITY`, `USING` + `WITH CHECK`, and `REVOKE TRUNCATE` under `NOBYPASSRLS`.
