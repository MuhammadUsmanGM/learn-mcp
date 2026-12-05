# Bad vs. Good Tool Design Comparison (Step 02)

Comparing [`src/bad-tool-example.ts`](src/bad-tool-example.ts) (`do_note`) against [`src/server.ts`](src/server.ts) (`list_notes`, `get_note`, `create_note`, `delete_note`).

| Dimension | Bad (`do_note`) | Good (`list_notes`, `get_note`, `create_note`, `delete_note`) | Why the good version wins |
| --- | --- | --- | --- |
| **Tool name & granularity** | Single vague omnibus tool `do_note` with an `action` string | Four single-purpose tools using user vocabulary (`notes`, `list`, `get`, `create`, `delete`) | Hosts that load tools on demand search names/descriptions; splitting lets reads and deletes carry different schemas and safety hints. |
| **Description** | Missing | Plain-English description stating what the tool does, when to call it, and which companion tool to use (`list_notes` before `get_note`/`delete_note`) | The model never reads server source code; descriptions are the prompt that drives accurate tool selection. |
| **Input schema** | `action: z.string()`, `data: z.record(...)` | Strict Zod 4 schemas with `z.enum(["sales", "followup", "pricing", "general"])`, `.trim().min(1).max(...)`, and bounded `limit` (1–50) | Invalid calls fail early with clear schema guidance instead of reaching storage with guessed field names. |
| **Output shape** | Plain `"ok"` string | `structuredContent` matching `outputSchema` plus a concise human-readable text summary (and compact previews in `list_notes`) | Downstream UIs/widgets can reliably read typed fields while keeping conversation context small. |
| **Annotations** | None | `readOnlyHint: true` on `list_notes`/`get_note`; `destructiveHint: true` on `delete_note` | Claude and ChatGPT can auto-approve safe reads while prompting the user before irreversible deletes. |
| **Error handling** | Throws opaque `ERR_404` | Returns `isError: true` stating which note ID was missing and suggesting `list_notes` | The model can recover automatically instead of telling the user the server crashed. |
