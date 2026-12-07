# Directory Distribution Guide — `learn-mcp-step-20`

## 1. Directory vs. Custom Connector

- **Public Directory Listing:** Use for Stockroom's multi-tenant SaaS connector (`https://learn-mcp-step-20.q19071251.workers.dev/mcp`) so new retailers can discover and authorize it via OAuth.
- **Custom Connector:** Use for enterprise tenants on dedicated Neon databases or private SSO who do not want a public listing.

## 2. Claude Connectors Directory Checklist

- [x] **Transport & Auth:** Streamable HTTP at `/mcp`, OAuth 2.1 + PKCE + CIMD (`/.well-known/oauth-protected-resource`), no static API key prompts.
- [x] **Tool Annotations:** `readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint` set accurately on all tools.
- [x] **MCP Apps Widgets:** Self-contained `ui://stockroom/*.html` bundles with strict CSP (`connectDomains: []`, `resourceDomains: []`) and light/dark theme support.
- [x] **No In-Chat Checkout:** `get_my_plan` displays usage only; `upgrade_plan` opens Stripe Checkout outside the chat via URL-mode elicitation.
- [x] **Privacy Policy & Terms:** Drafted below (host at `/privacy` and `/terms` before public submission).
- [x] **Reviewer Test Account:** Seeded demo organization credentials provided in the submission form (non-production test data, test-mode Stripe only).
- [x] **Screenshots:** `claude.png` and `chatgpt.png` showing limit enforcement and `get_my_plan` after test-mode upgrade.

## 3. ChatGPT Plugin Directory Compliance (OpenAI Guidelines Section 5.1)

- OpenAI's commerce guidelines prohibit listed plugins from promoting upgrades, showing pricing tiers, or linking to external checkout flows.
- **Compliance Switch:** Set `CHATGPT_DIRECTORY_LISTING="true"` in `wrangler.jsonc` for a ChatGPT-listed deployment. This keeps server-side plan and usage limits enforced while hiding upgrade links in `PLAN_LIMIT_REACHED` messages, omitting `upgradeNote` from `get_my_plan`, and disabling `upgrade_plan`.

## 4. Privacy Policy Draft

> **Stockroom MCP Connector Privacy Policy**
> Stockroom processes only the organization ID, user ID, and business records (orders, products, policy documents, and report runs) required to fulfill your requests. OAuth tokens are scoped per company (`org_id`) and verified on every request. Structured observability logs redact credentials, tokens, and personal data. Payment card details are never collected by Stockroom or passed through the AI chat; all billing is handled directly by Stripe.

## 5. Terms of Service Draft

> **Stockroom MCP Connector Terms of Service**
> Access is governed by your company's active plan (`Free`: 50 calls/mo, `Pro`: 1,500 calls/mo, `Team`: 10,000 calls/mo). Destructive actions require explicit confirmation. Automated usage limits protect service stability. Subscriptions may be canceled at any time via Stripe.

## 6. Reviewer Test Account Plan

- **Server URL:** `https://learn-mcp-step-20.q19071251.workers.dev/mcp`
- **Reviewer Account:** `reviewer@stockroom-demo.example` (seeded in `AUTH_DB` with access to `Stockroom Demo Co`, role `admin`, Stripe test-mode only).
- **Still Missing Before Public Submission:** Host `/privacy` and `/terms` on a custom domain (`mcp.stockroom.example.com`) and switch Stripe from test mode to live mode only for the public production release.
