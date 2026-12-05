Live MCP URL: https://learn-mcp-step-04.muhammadusmangm.workers.dev/mcp

# Step 04: Adding Authorization with Better Auth and D1 — Notes

## Setup, Migrate, and Deploy

1. Create Step 04's own KV namespace and D1 database:
   ```bash
   nvm use
   cd step-04-auth
   npx wrangler kv namespace create learn-mcp-step-04-notes
   npx wrangler d1 create learn-mcp-step-04-auth
   ```
   Ensure `wrangler.jsonc` binds `NOTES` to the new KV ID and `AUTH_DB` to the new D1 `database_id`.

2. Apply Better Auth D1 migrations (local and remote):
   ```bash
   npm run db:migrate:local
   npm run db:migrate:remote
   ```

3. Set the production auth secret (never commit secrets):
   ```bash
   openssl rand -base64 32
   npx wrangler secret put BETTER_AUTH_SECRET
   ```

4. Typecheck, test, and deploy:
   ```bash
   npm run typecheck
   npm test
   npm run deploy
   ```

## Security & Architecture Notes
- **OAuth 2.1 + MCP Discovery:** Better Auth's `@better-auth/mcp` plugin serves `/.well-known/oauth-protected-resource` (and `/mcp` suffix) and `/.well-known/oauth-authorization-server`. Unauthenticated calls to `/mcp` receive `401 Unauthorized` with `WWW-Authenticate` pointing to the protected-resource metadata.
- **Client Registration:** Uses `@better-auth/cimd` (`metadataProfile: "mcp-2026-07-28"`) with a custom safe fetcher (`src/cimd-fetch.ts`) that blocks `301/302/303/307/308` redirects and private hosts while allowing `304 Not Modified` for `If-None-Match` cache revalidation. Dynamic Client Registration stays enabled as a fallback for clients that use DCR.
- **Identity & Live Role Check:** `userId` and `orgId` come strictly from the verified JWT (`requireMcpAuth`, checking signature, issuer, audience = `/mcp`, and expiry) — never from tool arguments. Membership and role (`admin` vs `member`) are re-queried from D1's `member` table on every request.
- **Per-User Isolation:** Every KV key is prefixed `org:<orgId>:user:<userId>:note:<noteId>` across all tools and `note://{id}` resources. `list_company_members` checks `identity.role === "admin"` on every call and queries only `identity.orgId`.

## In My Words
Stockroom MCP keeps sales team's customer notes in one place nd AI assistant can be asked to save, find, delete and open them.You Sign in with your company and see your own notes admisn can also see whos on the team and their roles.

## Reflection
- **What I learned:** Learned How to secure a remote MCP server with sign-in so each user is identified sees their own nottes and only admins can view company members.
- **What was hard and how I got past it:** Understanding that the sign-in is same aas having permissions so seperated two by checking who the user is first then checking their company role before retruning any data.
- **What I will learn next on my own:** How to test access control properly, including blocking non-admins and other compnaies and how to add audit logs so sensitive actions like deleting can be reviewed.
