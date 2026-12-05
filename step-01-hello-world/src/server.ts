import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

const greetInputSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, "Name must not be empty.")
    .describe("The person's name to greet, e.g. 'Ayesha'."),
});

const getTimeInputSchema = z.object({
  timezone: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe(
      "Optional IANA timezone name such as 'Asia/Karachi', 'UTC', or 'America/New_York'. Defaults to 'UTC'."
    ),
});

/**
 * Builds a fresh stateless McpServer instance for a single request.
 * No request-scoped data is ever stored in module scope.
 */
export function createServer(): McpServer {
  const server = new McpServer({
    name: "learn-mcp-step-01",
    version: "0.1.0",
  });

  server.registerTool(
    "greet",
    {
      title: "Greet User",
      description:
        "Return a friendly greeting for a given person's name. Use this when the user asks to greet someone or test the Stockroom MCP connection.",
      inputSchema: greetInputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ name }) => {
      return {
        content: [
          {
            type: "text",
            text: `Hello, ${name}! Welcome to Stockroom's remote MCP server (Step 01).`,
          },
        ],
      };
    }
  );

  server.registerTool(
    "get_time",
    {
      title: "Get Current Time",
      description:
        "Return the current date and time in an optional IANA timezone (defaults to UTC). Use this when the user asks what time it is in a city, country, or timezone.",
      inputSchema: getTimeInputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ timezone }) => {
      const tz = timezone ?? "UTC";
      const now = new Date();

      try {
        const formatted = new Intl.DateTimeFormat("en-US", {
          timeZone: tz,
          dateStyle: "full",
          timeStyle: "long",
        }).format(now);

        return {
          content: [
            {
              type: "text",
              text: `Current time in ${tz}: ${formatted} (ISO: ${now.toISOString()})`,
            },
          ],
        };
      } catch {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `Invalid IANA timezone "${tz}". Try a valid identifier like "UTC", "Asia/Karachi", or "Europe/London".`,
            },
          ],
        };
      }
    }
  );

  return server;
}
