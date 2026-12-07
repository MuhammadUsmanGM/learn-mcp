Live URL: https://learn-mcp-step-16.q19071251.workers.dev/mcp

## What I Built

- Copied `step-15-events/` into `step-16-security-hardening/`, updated all identifiers to `learn-mcp-step-16`, and provisioned Step 16 resources:
  - Neon branch `step-16` (`br-fancy-smoke-bdzeyy57` on `learn-mcp-shared`, parent `step-15`, expiration `Never`)
  - D1 `learn-mcp-step-16-auth` (`483f59c2-f6bf-4248-a469-9c9baebe147c`) with Migration `0003_audit_logs.sql`
  - KV `learn-mcp-step-16-settings` (`de5299fcdfd54bb185a2abd62bf72051`)
  - Queues: `learn-mcp-step-16-order-imports` (+ DLQ) and `learn-mcp-step-16-events` (+ DLQ)
  - Workflow: `learn-mcp-step-16-sales-report`
- Wrote the threat model and risk-to-test matrix in [SECURITY.md](./SECURITY.md).
- Hardened token & scope checks (`src/security.ts`, `src/index.ts`): `verifyTokenAudienceAndIssuer` checks `iss` (`${baseURL}/api/auth`), `aud` (`/mcp` resource only), and `exp`; `checkToolAuthorization` combines MCP SDK v2 `requireScopes` with live D1 role checks (`403`).
- Added HMAC-sealed confirmation & elicitation (`src/confirmation.ts` using MCP SDK v2 `createRequestStateCodec` with `REQUEST_STATE_SECRET`) for `cancel_order`, binding `{ orgId, userId, toolName, argsHash }` with a 5-minute TTL and two-call `confirmationToken` fallback.
- Added `frameUntrustedText`, `redactSecrets`, and D1 `audit_logs` (`src/audit.ts`, `list_audit_logs` admin tool).

## Verification

- `npm run typecheck` passed (`wrangler types && tsc`, 0 errors).
- `npm test` passed: 10 test files, 45/45 tests passed in the Workers runtime, including `test/security/hardening.spec.ts` (wrong audience/issuer/expired token rejection, `403` scope/role checks, sealed confirmation tamper/changed-args/cross-user/cross-company refusal, CSV prompt-injection framing, secret redaction, and company-scoped audit logs).
- `npm run eval:retrieval` passed (10/10 policy top-3, 2/2 abstentions, 3/3 hybrid product-code top-1).
- Deployed to `https://learn-mcp-step-16.q19071251.workers.dev/mcp`.
- Tested in **Claude** (shared tier `org_141c6ec930e9`) and **ChatGPT** (shared tier `org_141c6ec930e9`):
  - `claude.png` & `claude-2.png`: `cancel_order` sealed confirmation challenge, tampered `invalid-token` refusal (`"Invalid, expired, tampered, or cross-tenant confirmation token."`), and `list_audit_logs` showing denied entries with no secrets/PII.
  - `claude-3.png`: `get_sales_summary` (`Sales Revenue Chart`, `PKR 3,777,500`, `19` orders) still working cleanly.
  - `chatgpt.png`: `cancel_order` confirmation token issued -> `invalid-token` rejected -> `list_audit_logs` showing denied entries.
  - `chatgpt-2.png` & `chatgpt-3.png`: `get_sales_summary` (`Sales Revenue Chart` + 2026 monthly table, `PKR 3,777,500`, `19` orders).

## In My Words

Stockroom is now hardened so it's safe to show a retailer's security team. Risky actions like cancelling an order need a one-time confirmation tied to the exact user, company and order, and admins can review a log of who used which tool and whether it worked. The log records no secrets or personal details.

## Reflection

- **What I learned:** to threat-model an MCP server and harden it, with safe confirmation for destructive actions, an audit log that holds no secrets, and checks that stop one company or user from reaching another's data.
- **What was hard and how I got past it:** Stopping text inside data from steering the model into a risky action, so I required a signed confirmation token for destructive tools and tested that tampered or cross-company tokens are refused.
- **What I will learn next on my own:** run automated security tests that plant attacks, such as injected instructions and wrong-audience tokens, and add monitoring that alerts on repeated denials.
