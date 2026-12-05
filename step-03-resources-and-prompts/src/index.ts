import { env } from "cloudflare:workers";
import { createMcpHandler } from "agents/mcp/server";
import { createServer } from "./server";

// Created once at module level; invokes createServer(env) per request and notifies
// open subscriptions/listen streams on this handler when notes are created or deleted.
const mcpHandler = createMcpHandler(
  () =>
    createServer(env, {
      onResourcesChanged: () => mcpHandler.notify.resourcesChanged(),
    }),
  {
    route: "/mcp",
  }
);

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
        server: "learn-mcp-step-03",
        mcpEndpoint: "/mcp",
      });
    }

    return new Response("Not Found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
