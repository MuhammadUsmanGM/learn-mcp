Live URL: https://learn-mcp-step-10.muhammadusmangm.workers.dev/mcp

# Step 10 Notes — Skills over MCP

## What I Built

- **Per-company playbooks migration (`db/migrations/008_company_playbooks.sql`):** Added `public.company_playbooks` (`org_id PK`, `sales_targets`, `product_terms`, `sign_off_steps`, `updated_at`) to both the shared (`step-10`) and dedicated (`step-10`) Neon branches with forced Row-Level Security (`USING` + `WITH CHECK`), `TRUNCATE` revoked, and least-privilege `stockroom_connector` DML grants.
- **Versioned shared skill (`skills/monthly-sales-review/SKILL.md`):** Guides the model through preparing a monthly sales review by checking `company-playbook`, pulling exact totals with `get_sales_summary` (SalesChart), inspecting open orders with `list_orders` (OrdersTable), optionally checking policies via `search_sales_policy`, and writing a concise executive summary. Contains zero company-specific data.
- **Per-company dynamic skill & SDK v2 extension (`src/playbook.ts`, `src/skills.ts`):** Attached `@modelcontextprotocol/server/ext/skills` (`SkillsExtension`, `io.modelcontextprotocol/skills`, `skill://stockroom/`) to serve both `monthly-sales-review` and each caller's own `company-playbook` built from Neon via `forTenant` (never from tool input).
  - Returned with `cacheScope: "private"` (`ttlMs: 0`) so no shared cache ever leaks one company's skill list or playbook to another.
  - Admin-authored fields are strictly quarantined as quoted reference data (`> ...`, triple backticks neutralized) under a clear heading — never as instructions.
  - Uses `skillEntry(...)` so SHA-256 digests automatically change whenever playbook settings change, prompting clients to re-approve updated skill content.
- **Admin-only `update_company_playbook` tool (`src/server.ts`):** Enforces `ctx.role === "admin"` (`403 Forbidden` for members) and tight Zod length limits (`salesTargets` ≤ 400 chars, `productTerms` ≤ 500 chars, `signOffSteps` ≤ 500 chars).

## Client Support Status (`io.modelcontextprotocol/skills`)

- **Claude (`claude.ai` / Claude Desktop / Claude Code):** Skills over MCP (`io.modelcontextprotocol/skills`) is in public beta (enabled by default on Pro/Max/Ultra plans, admin toggle on Team plans). Where supported, clients discover `monthly-sales-review` and `company-playbook` via `skills/list` and prompt the user to approve before loading; on plans without beta Skills enabled, all tools, widgets, and `update_company_playbook` continue to work normally.
- **ChatGPT (custom MCP server):** Partial support for the beta Skills extension; all Stockroom tools, React MCP Apps widgets, and `update_company_playbook` work normally.

## Verification

- `npm run build:widgets` + `npm run typecheck` (`wrangler types && tsc`): passed with 0 errors.
- `npm test` (`vitest run` with `remoteBindings: false`): **19 / 19** tests passed (`test/skills/skills.spec.ts` 4/4, `test/widgets/widgets.spec.ts` 2/2, `test/retrieval/retrieval.spec.ts` 6/6, `test/tenancy/isolation.spec.ts` 7/7 — proving cross-tenant isolation across `skills/list`, `skills/get`, and `resources/read`, digest updates on change, quoted-data quarantine, and member `403` rejection).
- `npm run eval:retrieval`: passed 10/10 found-in-top-3 + 2/2 abstentions.
- CI workflow added: `.github/workflows/step-10-ci.yml`.
- Deployed to Cloudflare Workers: `https://learn-mcp-step-10.muhammadusmangm.workers.dev/mcp`.
- Tested in **Claude** (`claude.png` — monthly sales review with `SalesChart` + `OrdersTable` on shared tier `org_141c6ec930e9`; `claude-2.png` — admin `update_company_playbook` saving `PKR 3,500,000 for Q1` and preserving Regional Sales Manager sign-off rules with digest re-approval notice) and **ChatGPT** (`chatgpt.png` — monthly sales review with `SalesChart` showing PKR 6,870,500 on dedicated enterprise tier `org_cecb8f981f90`; `chatgpt-2.png` — admin `update_company_playbook` saving `PKR 8,500,000` for Q1 with digest re-approval notice). Both clients ran on Free plans where beta `skills/list` is not enabled yet; `skills/list`, `skills/get`, and `resources/read` are verified end-to-end by `test/skills/skills.spec.ts`.


## In My Words

Stockroom now teaches the assistant how your company likes to sell, including your targets, product terms and sign-off steps, alongside a shared guide for monthly sales reviews. Your team gets help that follows your own rules, while admins can update them and each business sees only its own.

## Reflection

- **What I learned:** How an MCP server can share skills along with its tools, with one common sales-review guide for everyone and a separate playbook built from each company's own settings.
- **What was hard and how I got past it:** Admin-written rules could steer the model like instructions, so I limited their length, stored them as plain data and showed them as quoted reference text.
- **What I will learn next on my own:** How different AI apps load and approve server skills, and test what happens when a playbook changes or the app don't support skills.