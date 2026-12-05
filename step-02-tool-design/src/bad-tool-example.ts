import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

/**
 * DELIBERATELY BADLY DESIGNED TOOL — FOR COMPARISON ONLY.
 * Never registered on the production MCP server.
 *
 * Problems demonstrated here:
 * 1. Vague omnibus name ("do_note") conflates read, create, and destructive delete.
 * 2. No description, so the model has to guess what inputs or actions exist.
 * 3. Loose schema (unconstrained strings, arbitrary payload object) lets bad calls through.
 * 4. No annotations: hosts cannot distinguish safe reads from irreversible deletes.
 * 5. No structured output and opaque thrown error ("ERR_404") instead of recoverable guidance.
 */
export function registerBadToolExample(server: McpServer): void {
  server.registerTool(
    "do_note",
    {
      inputSchema: z.object({
        action: z.string(),
        data: z.record(z.string(), z.unknown()).optional(),
      }),
    },
    async ({ action }) => {
      if (action === "get") {
        throw new Error("ERR_404");
      }
      return {
        content: [{ type: "text", text: "ok" }],
      };
    }
  );
}
