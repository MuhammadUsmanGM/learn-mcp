import { createMcpHandler } from "agents/mcp/server";
import { createServer } from "./server";

// Created once at module level; invokes createServer() per request so no state is shared across calls.
const mcpHandler = createMcpHandler(() => createServer(), {
  route: "/mcp",
});

export default {
  async fetch(
    request: Request,
    env: Env,
    ctx: ExecutionContext
  ): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/mcp") {
      return mcpHandler(request, env, ctx);
    }

    if (url.pathname === "/" && request.method === "GET") {
      return Response.json({
        ok: true,
        server: "learn-mcp-step-01",
        mcpEndpoint: "/mcp",
      });
    }

    return new Response("Not Found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
