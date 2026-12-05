import { env } from "cloudflare:workers";
import { requireMcpAuth } from "@better-auth/mcp";
import { createMcpHandler } from "agents/mcp/server";
import {
  type AuthenticatedIdentity,
  createAuth,
  ensurePersonalOrganization,
  resolveBaseUrl,
  resolveLiveMembership,
} from "./auth";
import { renderConsentPage, renderSignInPage } from "./pages";
import { createServer } from "./server";

// Created once at module level; per-request verified identity is passed via authInfo.extra.
const mcpHandler = createMcpHandler(
  ({ authInfo }) => {
    const identity = authInfo?.extra?.identity as
      | AuthenticatedIdentity
      | undefined;
    if (!identity) {
      throw new Error("Authenticated identity is required for /mcp.");
    }
    return createServer(env, identity, {
      onResourcesChanged: () => mcpHandler.notify.resourcesChanged(),
    });
  },
  {
    route: "/mcp",
  }
);

export default {
  async fetch(
    request: Request,
    workerEnv: Env,
    _ctx: ExecutionContext
  ): Promise<Response> {
    const url = new URL(request.url);

    // Health check
    if (url.pathname === "/" && request.method === "GET") {
      return Response.json({
        ok: true,
        server: "learn-mcp-step-04",
        mcpEndpoint: "/mcp",
        authEnabled: true,
      });
    }

    // Minimal sign-in & OAuth consent UI pages
    if (url.pathname === "/sign-in" && request.method === "GET") {
      return renderSignInPage(url.search);
    }

    if (url.pathname === "/consent" && request.method === "GET") {
      return renderConsentPage(url.searchParams);
    }

    const auth = createAuth(workerEnv, request.url);

    // Better Auth routes + RFC 9728 / OAuth 2.1 / OIDC discovery metadata
    if (
      url.pathname.startsWith("/api/auth") ||
      url.pathname.startsWith("/.well-known/")
    ) {
      return auth.handler(request);
    }

    // Protected MCP endpoint
    if (url.pathname === "/mcp") {
      if (request.method === "OPTIONS") {
        return mcpHandler.fetch(request);
      }

      const baseURL = resolveBaseUrl(workerEnv, request.url);
      const resource = `${baseURL}/mcp`;

      const protectedHandler = requireMcpAuth(
        auth,
        async (req, claims) => {
          const userId = typeof claims.sub === "string" ? claims.sub : "";
          if (!userId) {
            return Response.json(
              { error: "invalid_token", error_description: "Token missing sub claim." },
              { status: 401 }
            );
          }

          let orgId =
            typeof claims.org_id === "string" && claims.org_id.length > 0
              ? claims.org_id
              : "";

          if (!orgId) {
            const fallback = await ensurePersonalOrganization(
              workerEnv.AUTH_DB,
              { id: userId }
            );
            orgId = fallback.orgId;
          }

          // Re-check membership and live role against D1 on every request.
          const identity = await resolveLiveMembership(
            workerEnv.AUTH_DB,
            userId,
            orgId
          );

          if (!identity) {
            return Response.json(
              {
                error: "access_denied",
                error_description:
                  "You are no longer a member of the company bound to this token.",
              },
              { status: 403 }
            );
          }

          const rawAuthHeader = req.headers.get("authorization") ?? "";
          const token = rawAuthHeader.replace(/^Bearer\s+/i, "");
          const scopes =
            typeof claims.scope === "string"
              ? claims.scope.split(/\s+/).filter(Boolean)
              : [];

          return mcpHandler.fetch(req, {
            authInfo: {
              token,
              clientId:
                typeof claims.azp === "string"
                  ? claims.azp
                  : typeof claims.client_id === "string"
                    ? claims.client_id
                    : "unknown",
              scopes,
              extra: { identity },
            },
          });
        },
        { resource }
      );

      return protectedHandler(request);
    }

    return new Response("Not Found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
