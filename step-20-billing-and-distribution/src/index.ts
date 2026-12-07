import { env } from "cloudflare:workers";
import { requireMcpAuth } from "@better-auth/mcp";
import { createMcpHandler } from "agents/mcp/server";
import { handleStripeWebhook } from "./billing";
import {
  createAuth,
  ensurePersonalOrganization,
  resolveBaseUrl,
} from "./auth";
import {
  EVENT_QUEUE_NAME,
  type OutboxQueueMessage,
  handleEventsQueue,
} from "./events";
import {
  type OrderImportMessage,
  handleOrderImportQueue,
} from "./imports";
import {
  renderAcceptInvitePage,
  renderConsentPage,
  renderSignInPage,
} from "./pages";
import { createServer } from "./server";
import { verifyTokenAudienceAndIssuer } from "./security";
import {
  type TenantContext,
  acceptCompanyInvitation,
  listUserCompanies,
  resolveTenantContext,
} from "./tenant";

// Durable Object and Workflow classes must be exported from the Worker's main module.
export { UserState } from "./user-state";
export { CompanyBilling } from "./company-billing";
export { SalesReportWorkflow } from "./workflows/sales-report";

const mcpHandler = createMcpHandler(
  ({ authInfo }) => {
    const tenant = authInfo?.extra?.tenant as TenantContext | undefined;
    const baseURL = authInfo?.extra?.baseURL as string | undefined;
    if (!tenant) {
      throw new Error("Verified TenantContext is required for /mcp.");
    }
    return createServer(env, tenant, baseURL ?? resolveBaseUrl(env));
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

    if (url.pathname === "/webhooks/stripe" && request.method === "POST") {
      const rawBody = await request.text();
      const sig = request.headers.get("stripe-signature");
      const res = await handleStripeWebhook(workerEnv, rawBody, sig);
      return Response.json(res.body, { status: res.status });
    }

    if (url.pathname === "/billing/test-checkout" && request.method === "GET") {
      const sessionId = url.searchParams.get("session_id") ?? "unknown";
      const plan = url.searchParams.get("plan") ?? "pro";
      return new Response(
        `<!doctype html><html><body style="font-family:sans-serif;max-width:520px;margin:40px auto;padding:20px"><h2>Stockroom Test-Mode Stripe Checkout</h2><p>Session: <code>${sessionId.replace(/[<>&"]/g, "")}</code></p><p>Plan: <strong>${plan.replace(/[<>&"]/g, "")}</strong></p><p>In test mode, Stripe sends a signed <code>checkout.session.completed</code> webhook to <code>/webhooks/stripe</code> to activate your company plan.</p></body></html>`,
        { headers: { "content-type": "text/html; charset=utf-8" } }
      );
    }

    if (url.pathname === "/" && request.method === "GET") {
      return Response.json({
        ok: true,
        server: "learn-mcp-step-20",
        mcpEndpoint: "/mcp",
        authEnabled: true,
        multiTenant: true,
        isolationTiers: ["shared", "dedicated"],
      });
    }

    if (url.pathname === "/sign-in" && request.method === "GET") {
      return renderSignInPage(url.search);
    }

    const auth = createAuth(workerEnv, request.url);

    if (url.pathname === "/consent" && request.method === "GET") {
      const sessionData = await auth.api
        .getSession({ headers: request.headers })
        .catch(() => null);
      if (sessionData?.user?.id) {
        const companies = await listUserCompanies(
          workerEnv.AUTH_DB,
          sessionData.user.id
        );
        const activeOrgId =
          (sessionData.session as { activeOrganizationId?: string | null })
            ?.activeOrganizationId ?? null;
        return renderConsentPage(url.searchParams, companies, activeOrgId);
      }
      return renderConsentPage(url.searchParams);
    }

    if (url.pathname === "/api/select-company" && request.method === "POST") {
      const sessionData = await auth.api
        .getSession({ headers: request.headers })
        .catch(() => null);
      if (!sessionData?.user?.id || !sessionData?.session?.id) {
        return Response.json(
          { ok: false, error: "Sign in required." },
          { status: 401 }
        );
      }

      const body = (await request.json().catch(() => ({}))) as {
        orgId?: string;
      };
      const targetOrgId =
        typeof body.orgId === "string" ? body.orgId.trim() : "";
      if (!targetOrgId) {
        return Response.json(
          { ok: false, error: "orgId is required." },
          { status: 400 }
        );
      }

      const memberRow = await workerEnv.AUTH_DB.prepare(
        "SELECT id FROM member WHERE userId = ? AND organizationId = ? LIMIT 1"
      )
        .bind(sessionData.user.id, targetOrgId)
        .first<{ id: string }>();

      if (!memberRow) {
        return Response.json(
          { ok: false, error: "You are not a member of that company." },
          { status: 403 }
        );
      }

      await workerEnv.AUTH_DB.prepare(
        "UPDATE session SET activeOrganizationId = ?, updatedAt = ? WHERE id = ?"
      )
        .bind(targetOrgId, new Date().toISOString(), sessionData.session.id)
        .run();

      return Response.json({ ok: true, orgId: targetOrgId });
    }

    if (url.pathname === "/accept-invite" && request.method === "GET") {
      const invitationId = url.searchParams.get("id") ?? "";
      const sessionData = await auth.api
        .getSession({ headers: request.headers })
        .catch(() => null);
      return renderAcceptInvitePage(
        invitationId,
        sessionData?.user?.email ?? null
      );
    }

    if (url.pathname === "/api/accept-invite" && request.method === "POST") {
      const sessionData = await auth.api
        .getSession({ headers: request.headers })
        .catch(() => null);
      if (!sessionData?.user?.id || !sessionData?.user?.email) {
        return Response.json(
          { ok: false, error: "Sign in required to accept an invitation." },
          { status: 401 }
        );
      }

      const body = (await request.json().catch(() => ({}))) as {
        invitationId?: string;
      };
      const invitationId =
        typeof body.invitationId === "string" ? body.invitationId.trim() : "";
      if (!invitationId) {
        return Response.json(
          { ok: false, error: "invitationId is required." },
          { status: 400 }
        );
      }

      const result = await acceptCompanyInvitation(
        workerEnv.AUTH_DB,
        { id: sessionData.user.id, email: sessionData.user.email },
        invitationId
      );

      if (!result.ok) {
        return Response.json(result, { status: 403 });
      }
      return Response.json(result, { status: 200 });
    }

    if (
      url.pathname.startsWith("/api/auth") ||
      url.pathname.startsWith("/.well-known/")
    ) {
      return auth.handler(request);
    }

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
              {
                error: "invalid_token",
                error_description: "Token missing sub claim.",
              },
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

          const tokenCheck = verifyTokenAudienceAndIssuer(
            claims,
            `${baseURL}/api/auth`,
            resource
          );
          if (!tokenCheck.ok) {
            return Response.json(
              {
                error: "invalid_token",
                error_description: tokenCheck.error,
              },
              { status: 401 }
            );
          }

          const tenant = await resolveTenantContext(
            workerEnv.AUTH_DB,
            userId,
            orgId
          );

          if (!tenant) {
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
              extra: { tenant, baseURL },
            },
          });
        },
        { resource }
      );

      return protectedHandler(request);
    }

    return new Response("Not Found", { status: 404 });
  },
  async queue(
    batch: MessageBatch<unknown>,
    workerEnv: Env
  ): Promise<void> {
    if (batch.queue === EVENT_QUEUE_NAME || batch.queue.endsWith("-events")) {
      await handleEventsQueue(
        batch as MessageBatch<OutboxQueueMessage>,
        workerEnv
      );
      return;
    }
    await handleOrderImportQueue(
      batch as MessageBatch<OrderImportMessage>,
      workerEnv
    );
  },
} satisfies ExportedHandler<Env>;
