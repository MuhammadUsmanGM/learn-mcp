Live URL: https://learn-mcp-step-07.muhammadusmangm.workers.dev/mcp

# Step 07 Notes — Multi-Tenant MCP Servers and Databases

## What I Built

- **Hybrid multi-tenant architecture (`TENANCY.md`):** Shared tables with forced RLS for small distributors (`shared` tier → `DB` Hyperdrive) and a dedicated Neon project for enterprise retailers (`dedicated` tier → `DB_DEDICATED` Hyperdrive), both running identical numbered migrations (`001`–`006`).
- **Single per-request tenant context (`src/tenant.ts`):** Resolves `{ orgId, userId, role, tier, dbBinding, email, requestId }` once per `/mcp` request from the verified token and live D1 `member` + `tenants` tables, plus reusable helpers (`tenantKey`, `tenantObjectName`, `createTenantEnvelope`) for Steps 8–21.
- **Opaque tenant router (`src/db.ts`):** Routes shared-tier tenants to `env.DB` and dedicated-tier tenants to `env.DB_DEDICATED` inside `forTenant(env, ctx, ...)`, with `BEGIN ISOLATION LEVEL READ COMMITTED` and transaction-local `set_config('app.tenant_id', $1, true)`.
- **Company settings & lifecycle tools (`src/server.ts`, `src/company-settings.ts`, `src/pages.ts`):** Added `list_my_companies`, `get_company_settings`, admin-only `update_company_settings` (Neon + forced RLS + KV cache under `org:<orgId>:settings`), admin-only `invite_member`, admin-only `remove_member`, `/accept-invite` page, and a multi-company picker on `/consent`.
- **Cross-tenant test suite (`test/tenancy/isolation.spec.ts`):** Verified shared vs. dedicated routing, KV isolation, unauthorized company switch (`403`), invite hijack (`403`), member role rejection (`403`), instant demotion & removal revocation (`403`), and static/architecture guards.

## Verification

- `npm run typecheck` (`wrangler types && tsc`): passed with 0 errors.
- `npm test` (`vitest run` in Workers runtime): 7/7 tests passed in `test/tenancy/isolation.spec.ts`.
- Deployed to Cloudflare Workers: `https://learn-mcp-step-07.muhammadusmangm.workers.dev/mcp`.
- Tested in **Claude** (`claude.png` — shared tier `org_141c6ec930e9` on `DB`) and **ChatGPT** (`chatgpt.png`, `chatgpt-2.png` — dedicated enterprise tier `org_cecb8f981f90` on `DB_DEDICATED`), confirming isolated settings, isolated orders from separate Neon databases, and refused cross-company access/switching.

## In My Words

Stockroom now serves more then one company from one place, while each company gets its own team, settings and sales data. Users can work with orders and sales reports, and admins can invite or remove teammates and adjust company settings.

## Reflection

- **What I learned:** To make one MCP server serve many companies, with each request tied to a company from the sign-in token and with roles, settings and cached data scoped to that company.
- **What was hard and how I got past it:** Keeping each company's data separate even if a query has a bug, so I added forced row-level security and set the company inside each transaction from the signed-in token.
- **What I will learn next on my own:** To allow authenticated users from any company to use the data tools for their own data, and to enhance security by enforcing stricter row-level permissions and session management.
