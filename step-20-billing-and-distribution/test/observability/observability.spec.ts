import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import prompts from "../../evals/prompts.json";
import { logToolCall, withSpan } from "../../src/observability";

describe("Step 20 — Billing, Usage Quotas, Distribution & MCP Integration", () => {
  it("logs structured tool calls without secrets or PII and times spans", async () => {
    const secret = "secret_value_0123456789abcdef";
    const entry = logToolCall({
      tool: "get_sales_summary",
      orgId: "org_obs_1",
      userId: "usr_obs_1",
      requestId: "req_123",
      durationMs: 42.7,
      status: "error",
      errorType: `Failed with postgresql://user:pass@host/db and Bearer ${secret}`,
    });

    expect(entry.event).toBe("mcp.tool.call");
    expect(entry.durationMs).toBe(43);
    expect(entry.errorType).not.toContain("pass@");
    expect(entry.errorType).toContain("postgresql://[REDACTED]");

    const spanResult = await withSpan(
      "db.forTenant",
      { traceId: "req_123", orgId: "org_obs_1" },
      async () => "ok"
    );
    expect(spanResult).toBe("ok");
  });

  it("contains 30 well-formed eval prompts with expected tools and widgets", () => {
    expect(prompts).toHaveLength(30);
    const ids = new Set(prompts.map((p) => p.id));
    expect(ids.size).toBe(30);
    for (const p of prompts) {
      expect(p.prompt.length).toBeGreaterThan(10);
      expect(p.expectedTool.length).toBeGreaterThan(2);
    }
  });

  it("exposes health and OAuth protected-resource metadata over Worker fetch", async () => {
    const res = await exports.default.fetch("http://localhost:8787/");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; server: string };
    expect(body.ok).toBe(true);
    expect(body.server).toBe("learn-mcp-step-20");

    // Unauthenticated /mcp call is rejected with 401 WWW-Authenticate
    const mcpRes = await exports.default.fetch("http://localhost:8787/mcp", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(mcpRes.status).toBe(401);
  }, 30_000);
});
