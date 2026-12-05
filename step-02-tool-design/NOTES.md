Live MCP URL: https://learn-mcp-step-02.muhammadusmangm.workers.dev/mcp

# Step 02: Designing Good Tools — Notes

## Setup, Run, Test, and Deploy

1. Create the Step 02 Workers KV namespace once:
   ```bash
   nvm use
   cd step-02-tool-design
   npx wrangler kv namespace create NOTES
   ```
   Copy the returned `id` into `wrangler.jsonc` under `kv_namespaces[0].id`.

2. Typecheck, test, run locally, and deploy:
   ```bash
   npm run typecheck
   npm test
   npm run dev       # http://localhost:8787/mcp
   npm run deploy    # deploys learn-mcp-step-02
   ```

See [TOOL-DESIGN-COMPARISON.md](TOOL-DESIGN-COMPARISON.md) and [src/bad-tool-example.ts](src/bad-tool-example.ts) for the bad-vs-good tool design comparison.

## Five Test Prompts (Claude & ChatGPT)
1. *"Save a pricing note for Karachi Foods: Ali asked for the updated wholesale price list by Friday."* → should call `create_note` with `tag: "pricing"`.
2. *"Log a follow-up note for Lahore Traders: confirm delivery address tomorrow morning."* → should call `create_note` with `tag: "followup"`.
3. *"What pricing notes do we have saved right now?"* → should call `list_notes` with `tag: "pricing"`.
4. *"Read the full note for Karachi Foods."* → should call `get_note` with the note ID from `list_notes`.
5. *"Remove the Lahore Traders note."* → should call `delete_note` (host prompts for confirmation because `destructiveHint: true`).

## In My Words
This mcp server is a simple notebook for sales repos built around their customer accounts. It can jot down calls or follow-ups and pricicng requests tag them and find them later if asked. It also let open a any note in full or permanently delete the ones not needed any more.

## Reflection
- **What I learned:** how to build an MCP server that lets AI create, list, read or delete sales account notes stored in Cloudflare WorkerS KV.
- **What was hard and how I got past it:** getting the assistant to pick the right tool and teh right note, got past it by writing clear tool description, setting input limits, and having it confirm the note ID before deleting one.
- **What I will learn next on my own:** To add authentication so each sales rep can see and manage their own notes.
