# Architecture & Enforced Boundaries — `learn-mcp-step-20`

Every change to this server must stay inside the boundaries below, enforced in CI by `scripts/check-architecture.sh`:

1. **Single Database Transaction & Tenant Entry (`src/db.ts` only):**
   - Only `src/db.ts` may import `"pg"`, construct a `Client`, open a transaction (`BEGIN`), or call `set_config('app.tenant_id', ...)`.
   - Tools, resources, queues, and workflows must call `forTenant(env, ctx, ...)` and never import `"pg"` directly.
2. **Single Tenant Key & DO Naming (`src/tenant.ts` only):**
   - Only `src/tenant.ts` may define `tenantKey`, `tenantObjectName`, and `createTenantEnvelope` so KV keys and Durable Object names can never drop the `org:<orgId>` prefix.
3. **Widget Isolation (`widgets/`):**
   - React widgets in `widgets/` must never import server code from `src/` or use `dangerouslySetInnerHTML`.
4. **No Caller-Supplied Identity in Tool Schemas (`src/`):**
   - Tool input schemas must never declare `orgId` or `userId` fields; tenant identity comes strictly from the verified OAuth `TenantContext`.
5. **No Hardcoded Secrets (`src/`):**
   - Secrets (`BETTER_AUTH_SECRET`, `REQUEST_STATE_SECRET`, Postgres credentials, live API keys) live in Wrangler secrets / `.dev.vars` (git-ignored), never in `src/`.
