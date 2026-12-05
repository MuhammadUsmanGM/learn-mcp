import { env } from "cloudflare:workers";
import { createMcpHandler } from "agents/mcp/server";
import { createServer } from "./server";

// Created once at module level; calls createServer(env) per request so no state leaks across calls.
const mcpHandler = createMcpHandler(() => createServer(env), {
  route: "/mcp",
});

export default {
  async fetch(
    request: Request,
    workerEnv: Env,
    ctx: ExecutionContext
  ): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/mcp") {
      return mcpHandler(request, workerEnv, ctx);
    }

    if (url.pathname === "/" && request.method === "GET") {
      return Response.json({
        ok: true,
        server: "learn-mcp-step-02",
        mcpEndpoint: "/mcp",
      });
    }

    return new Response("Not Found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
