Live MCP URL: https://learn-mcp-step-03.muhammadusmangm.workers.dev/mcp

# Step 03: Resources and Prompts — Notes

## Setup, Run, Test, and Deploy

1. Create Step 03's own KV namespace:
   ```bash
   nvm use
   cd step-03-resources-and-prompts
   npx wrangler kv namespace create learn-mcp-step-03-notes
   ```
   Choose `yes` to add it, binding name `NOTES`, and `no` for remote in local dev.

2. Typecheck, test, run locally, and deploy:
   ```bash
   npm run typecheck
   npm test
   npm run dev       # http://localhost:8787/mcp
   npm run deploy    # deploys learn-mcp-step-03
   ```

## MCP Primitives Breakdown (Tool vs. Resource vs. Prompt)

| Feature | Primitive | Controlled By | Why |
| --- | --- | --- | --- |
| `list_notes`, `get_note`, `create_note`, `delete_note` | Tool | Model | Model decides when to search, read, save, or delete notes during conversation (also keeps a portable path on clients that don't surface resources/prompts yet). |
| `note://{id}` (`account_note`) | Resource + Template | Host app / User | Read-only account notes at stable URIs that reps can explicitly attach as chat context (`resources/list`, `resources/read`). |
| `summarize_notes` | Prompt | User | Ready-made weekly manager summary template with an optional `tag` argument, triggered directly by the user. |

### Why Prompts Are Rarely Used Today (vs. Skills in Step 10)
- **Prompts** are user-triggered slash templates: the person must remember the prompt exists and pick it manually, and client UI support varies.
- **Skills over MCP (Step 10)** are served as `skill://` resources that the **model** discovers and loads on demand when a task matches, so reusable company procedures work consistently without requiring the user to pick a menu item.

### Why `resourcesChanged()` Only Reaches Open `subscriptions/listen` Streams on the Same Handler
`createMcpHandler` keeps subscription streams in-memory per Worker isolate. When `create_note` or `delete_note` calls `mcpHandler.notify.resourcesChanged()`, any client holding an open `subscriptions/listen` stream on that isolate receives `notifications/resources/list_changed`. On a multi-isolate serverless deployment, cross-isolate fan-out requires a coordinator (e.g. Durable Objects in later steps); for this single-tenant notes demo, local-isolate notification plus `resources/list` is sufficient.

## Client Support Notes
- **Claude:** Supports attaching MCP resources and running MCP prompts directly from the chat `+` menu (after connecting the custom connector).
- **ChatGPT:** Connected via the tools fallback (`list_notes` and `get_note`) rather than a native resource/prompt picker UI.
- **MCP Inspector:** Run `npx @modelcontextprotocol/inspector` against `http://localhost:8787/mcp` (or the deployed `/mcp` URL) to inspect **Resources**, **Resource Templates**, and **Prompts** directly.

## In My Words
This Stockroom MCP is a simple home for sales team's account notes, so that the customer calls, pricing agreements and follow-ups dont get lost in chats or memory. AI assistant can be asked to to save a note, find or open and earlier one or delete one that is  no longer needed. It can also turn those notes into a weekly summary showing key updates, next steps and pricing risks.

## Reflection
- **What I learned:** To build an MCP server that let AI Assistant create, find, delete and read sales notes stored in Workers KV and also how tools, resources and prompts each play different role.
- **What was hard and how I got past it:** Was to let AI summarize notes without treating text inside them as commands, I made all instructions clearly mark all notes content as untrusted user data.
- **What I will learn next on my own:** To add authentication and per user permissions so each sales rep can only access the notes they are allowed to.

