Live URL: https://learn-mcp-step-11.q19071251.workers.dev/mcp

# Step 11 Notes — Per-User State with Durable Objects

## What I Built

- **`UserState` Durable Object (`src/user-state.ts`, `src/user-state-client.ts`):** Added a SQLite-backed Cloudflare Durable Object class exported from `src/index.ts` and bound as `USER_STATE` in `wrangler.jsonc` (`compatibility_date: "2026-12-06"`, no `nodejs_compat`). Every user gets their own strongly consistent instance named `org:<orgId>:user:<userId>` via `tenantObjectName(ctx)` from the verified OAuth token — never from tool input. The `/mcp` handler remains completely stateless (`createMcpHandler`).
- **Multi-call draft order tools (`src/draft.ts`, `src/server.ts`):**
  - `add_to_draft`: validates the product (and optional customer) inside `forTenant(env, ctx, ...)` and appends/merges items in the user's `UserState` object, setting a 24-hour clean-up alarm.
  - `view_draft` (read-only): shows the user's current draft items, customer, notes, and estimated PKR total.
  - `clear_draft` (`destructiveHint: true`): discards only the draft without touching saved orders.
  - `submit_draft`: validates the draft, saves it to Neon through `create_order` using a deterministic `draftOrderId` (so retrying after a network hiccup returns the already-saved order instead of creating a duplicate), and clears the draft only after the order is saved (`clearDraftIfId`).
- **Exact per-user write rate limit:** `enforceWriteLimit` runs at the start of every write tool (`create_order`, `add_to_draft`, `clear_draft`, `submit_draft`, `update_company_settings`, `invite_member`, `remove_member`, `add_policy_document`, `update_company_playbook`), allowing at most **20 write calls per user per minute** using a sliding window inside `UserState`. When exceeded, it returns a clear, recoverable `RATE_LIMITED` error telling the model how many seconds to wait and not to retry sooner.
- **24-hour stale-draft alarm:** `UserState.alarm()` calls `expireStaleDraft()` to delete drafts left untouched for 24 hours; when no requests arrive, Cloudflare hibernates/evicts the object from memory while keeping its SQLite storage and scheduled alarm intact.
- **Second free Cloudflare account (`q19071251.workers.dev`):** Switched to a second free Cloudflare account from Step 11 onward (per `docs/costs-and-cleanup.md`) after reaching Account #1's free-tier 10 Hyperdrive configs limit, keeping Steps 01–10 live and untouched on Account #1.

## Verification

- `npm run build:widgets` + `npm run typecheck` (`wrangler types && tsc`): passed with 0 errors.
- `npm test` (`vitest run` with `remoteBindings: false`): **27 / 27** tests passed (`test/state/userstate.spec.ts` 8/8 including truly simultaneous 30-call rate-limit proof, same-user-different-company isolation proof, deterministic draft order ID, and 24-hour alarm expiry; `test/tenancy/isolation.spec.ts` 7/7; `test/retrieval/retrieval.spec.ts` 6/6; `test/skills/skills.spec.ts` 4/4; `test/widgets/widgets.spec.ts` 2/2).
- `npm run eval:retrieval`: passed 10/10 found-in-top-3 + 2/2 abstentions.
- CI workflow added: `.github/workflows/step-11-ci.yml`.
- Deployed to Cloudflare Workers: `https://learn-mcp-step-11.q19071251.workers.dev/mcp`.
- Tested in **Claude** (`claude.png` — shared tier `org_141c6ec930e9`) and **ChatGPT** (`chatgpt.png` — dedicated enterprise tier `org_cecb8f981f90`), building a draft order across messages, submitting it to Neon, and triggering the 20/min `RATE_LIMITED` error.

## In My Words

Stockroom now lets a sales rep build an order over several messages, adding items, reviewing the draft and submitting it when ready, without losing progress between chats. It also limits how fast each user can make changes, so one runaway script can't flood the system, alongside the existing sales reports, policy search and company rules.

## Reflection

- **What I learned:** Using Durable Objects to give each signed-in user a private place to keep a draft order and an exact rate-limit count, instead of keeping state in the stateless Worker.
- **What was hard and how I got past it:** Making sure two users could never share a draft or a count, so I named each object from the verified user ID in the token, never from tool input.
- **What I will learn next on my own:** To test draft expiry and rate limits under load, and decide when to use Durable Objects, KV or Neon for different kinds of data.