import { LATEST_PROTOCOL_VERSION } from "@modelcontextprotocol/server";
import { env, exports } from "cloudflare:workers";
import { SignJWT, exportJWK, generateKeyPair } from "jose";
import { beforeAll, describe, expect, it } from "vitest";
import { createCimdMetadataFetcher } from "../src/cimd-fetch";
import { BUSINESS_QUESTIONS, DESIGN_COMPARISONS } from "../src/sales-queries";

interface ToolDef {
  name: string;
  description?: string;
  inputSchema?: {
    properties?: Record<string, unknown>;
  };
  annotations?: {
    readOnlyHint?: boolean;
    destructiveHint?: boolean;
  };
}

interface JsonRpcResponse {
  jsonrpc: string;
  id: number | string;
  result?: {
    tools?: ToolDef[];
    content?: Array<{ type: string; text?: string }>;
    structuredContent?: Record<string, unknown>;
    isError?: boolean;
  };
  error?: {
    code: number;
    message: string;
  };
}

const BASE_URL = "http://localhost:8787";
const RESOURCE_URL = `${BASE_URL}/mcp`;
const KEY_ID = "step05-test-eddsa-1";
let privateSigningKey: CryptoKey;

async function applyTestMigrations() {
  const migrations = (
    env as unknown as {
      TEST_MIGRATIONS: Array<{ name: string; queries: string[] }>;
    }
  ).TEST_MIGRATIONS;

  for (const migration of migrations) {
    for (const query of migration.queries) {
      await env.AUTH_DB.prepare(query).run();
    }
  }
}

async function seedAuthKeyAndUsers() {
  const { publicKey, privateKey } = await generateKeyPair("EdDSA", {
    crv: "Ed25519",
    extractable: true,
  });
  privateSigningKey = privateKey;

  const publicJwk = await exportJWK(publicKey);
  const privateJwk = await exportJWK(privateKey);
  const now = new Date().toISOString();

  await env.AUTH_DB.prepare(
    `INSERT OR REPLACE INTO "jwks" (id, publicKey, privateKey, createdAt, alg, crv)
     VALUES (?, ?, ?, ?, ?, ?)`
  )
    .bind(
      KEY_ID,
      JSON.stringify(publicJwk),
      JSON.stringify(privateJwk),
      now,
      "EdDSA",
      "Ed25519"
    )
    .run();

  await env.AUTH_DB.batch([
    env.AUTH_DB.prepare(
      `INSERT OR REPLACE INTO "user" (id, name, email, emailVerified, createdAt, updatedAt)
       VALUES (?, ?, ?, 1, ?, ?)`
    ).bind("user_demo_admin", "Demo Admin", "admin@demo.test", now, now),
    env.AUTH_DB.prepare(
      `INSERT OR REPLACE INTO "user" (id, name, email, emailVerified, createdAt, updatedAt)
       VALUES (?, ?, ?, 1, ?, ?)`
    ).bind("user_demo_member", "Demo Member", "member@demo.test", now, now),
    env.AUTH_DB.prepare(
      `INSERT OR REPLACE INTO "user" (id, name, email, emailVerified, createdAt, updatedAt)
       VALUES (?, ?, ?, 1, ?, ?)`
    ).bind("user_other_org", "Other Admin", "admin@other.test", now, now),
    env.AUTH_DB.prepare(
      `INSERT OR REPLACE INTO "organization" (id, name, slug, createdAt)
       VALUES (?, ?, ?, ?)`
    ).bind("demo_stockroom", "Demo Stockroom", "demo-stockroom", now),
    env.AUTH_DB.prepare(
      `INSERT OR REPLACE INTO "organization" (id, name, slug, createdAt)
       VALUES (?, ?, ?, ?)`
    ).bind("org_empty_tenant", "Empty Tenant", "empty-tenant", now),
    env.AUTH_DB.prepare(
      `INSERT OR REPLACE INTO "member" (id, organizationId, userId, role, createdAt)
       VALUES (?, ?, ?, ?, ?)`
    ).bind("mem_1", "demo_stockroom", "user_demo_admin", "admin", now),
    env.AUTH_DB.prepare(
      `INSERT OR REPLACE INTO "member" (id, organizationId, userId, role, createdAt)
       VALUES (?, ?, ?, ?, ?)`
    ).bind("mem_2", "demo_stockroom", "user_demo_member", "member", now),
    env.AUTH_DB.prepare(
      `INSERT OR REPLACE INTO "member" (id, organizationId, userId, role, createdAt)
       VALUES (?, ?, ?, ?, ?)`
    ).bind("mem_3", "org_empty_tenant", "user_other_org", "admin", now),
  ]);
}

async function mintAccessToken(options: {
  sub: string;
  orgId: string;
  aud?: string;
}): Promise<string> {
  return new SignJWT({
    org_id: options.orgId,
    scope: "openid profile email mcp:tools",
    azp: "test-client",
  })
    .setProtectedHeader({ alg: "EdDSA", kid: KEY_ID })
    .setIssuer(`${BASE_URL}/api/auth`)
    .setAudience(options.aud ?? RESOURCE_URL)
    .setSubject(options.sub)
    .setIssuedAt()
    .setExpirationTime("10m")
    .sign(privateSigningKey);
}

async function callMcp(
  body: Record<string, unknown>,
  token?: string
): Promise<{ status: number; headers: Headers; payload?: JsonRpcResponse }> {
  const headers: Record<string, string> = {
    Host: "localhost:8787",
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
    "MCP-Protocol-Version": LATEST_PROTOCOL_VERSION,
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  const response = await exports.default.fetch(`${BASE_URL}/mcp`, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });

  if (response.status >= 400) {
    return { status: response.status, headers: response.headers };
  }

  const contentType = response.headers.get("content-type") ?? "";
  let payload: JsonRpcResponse;
  if (contentType.includes("text/event-stream")) {
    const raw = await response.text();
    const dataLine = raw.split("\n").find((line) => line.startsWith("data:"));
    if (!dataLine) {
      throw new Error(`No data line found in SSE response: ${raw}`);
    }
    payload = JSON.parse(dataLine.slice("data:".length).trim()) as JsonRpcResponse;
  } else {
    payload = (await response.json()) as JsonRpcResponse;
  }

  return { status: response.status, headers: response.headers, payload };
}

describe("learn-mcp-step-05", () => {
  beforeAll(async () => {
    await applyTestMigrations();
    await seedAuthKeyAndUsers();
  });

  it("exposes health check, OAuth metadata, and protects /mcp with 401", async () => {
    const health = await exports.default.fetch(`${BASE_URL}/`);
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({
      ok: true,
      server: "learn-mcp-step-05",
      mcpEndpoint: "/mcp",
      authEnabled: true,
      businessDatabase: "neon-postgres",
    });

    const unauth = await callMcp({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/list",
      params: {},
    });
    expect(unauth.status).toBe(401);
    expect(unauth.headers.get("www-authenticate")).toContain("resource_metadata=");
  });

  it("exposes read-only sales tools and enforces architecture guardrail (no orgId, userId, or sql inputs)", async () => {
    const token = await mintAccessToken({
      sub: "user_demo_admin",
      orgId: "demo_stockroom",
    });

    const { status, payload } = await callMcp(
      { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} },
      token
    );

    expect(status).toBe(200);
    const tools = payload?.result?.tools ?? [];
    const names = tools.map((t) => t.name).sort();
    expect(names).toEqual([
      "answer_business_question",
      "compare_designs",
      "describe_schema",
      "list_company_members",
    ]);

    const forbiddenInputs = new Set([
      "orgId",
      "org_id",
      "companyId",
      "tenantId",
      "userId",
      "user_id",
      "sql",
      "query",
    ]);

    for (const tool of tools) {
      expect(tool.annotations?.readOnlyHint).toBe(true);
      expect(tool.annotations?.destructiveHint).toBe(false);
      const props = Object.keys(tool.inputSchema?.properties ?? {});
      for (const prop of props) {
        expect(forbiddenInputs.has(prop)).toBe(false);
      }
    }
  });

  it("enforces admin role on list_company_members and keeps CIMD redirect protection", async () => {
    const memberToken = await mintAccessToken({
      sub: "user_demo_member",
      orgId: "demo_stockroom",
    });

    const denied = await callMcp(
      {
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: { name: "list_company_members", arguments: {} },
      },
      memberToken
    );
    expect(denied.status).toBe(200);
    expect(denied.payload?.result?.isError).toBe(true);
    expect(denied.payload?.result?.content?.[0]?.text).toContain("403");

    const fakeRedirect = (async () =>
      new Response(null, { status: 302, headers: { Location: "https://evil.test" } })) as typeof fetch;
    await expect(
      createCimdMetadataFetcher(fakeRedirect)("https://chatgpt.com/oauth/client.json")
    ).rejects.toThrow("refused redirect (302)");
  });

  const hasLivePostgres = Boolean(env.DATABASE_URL && env.DATABASE_URL.trim().length > 0);

  it.skipIf(!hasLivePostgres)(
    "runs describe_schema, all 10 business questions, and all 4 comparisons against real Neon Postgres with tenant isolation",
    async () => {
      const demoToken = await mintAccessToken({
        sub: "user_demo_admin",
        orgId: "demo_stockroom",
      });
      const emptyTenantToken = await mintAccessToken({
        sub: "user_other_org",
        orgId: "org_empty_tenant",
      });

      const schemaRes = await callMcp(
        {
          jsonrpc: "2.0",
          id: 10,
          method: "tools/call",
          params: { name: "describe_schema", arguments: {} },
        },
        demoToken
      );
      expect(schemaRes.status).toBe(200);
      expect(schemaRes.payload?.result?.isError).not.toBe(true);
      const tables = (
        schemaRes.payload?.result?.structuredContent as {
          tables: Array<{ table: string }>;
        }
      ).tables;
      expect(tables.map((t) => t.table)).toEqual([
        "customers",
        "categories",
        "products",
        "orders",
        "order_items",
      ]);

      for (const question of BUSINESS_QUESTIONS) {
        const res = await callMcp(
          {
            jsonrpc: "2.0",
            id: `q-${question}`,
            method: "tools/call",
            params: {
              name: "answer_business_question",
              arguments: { question },
            },
          },
          demoToken
        );
        expect(res.status).toBe(200);
        expect(res.payload?.result?.isError).not.toBe(true);
        const sc = res.payload?.result?.structuredContent as { rowCount: number };
        expect(sc.rowCount).toBeGreaterThan(0);
      }

      for (const comparison of DESIGN_COMPARISONS) {
        const res = await callMcp(
          {
            jsonrpc: "2.0",
            id: `c-${comparison}`,
            method: "tools/call",
            params: {
              name: "compare_designs",
              arguments: { comparison },
            },
          },
          demoToken
        );
        expect(res.status).toBe(200);
        expect(res.payload?.result?.isError).not.toBe(true);
      }

      // Cross-tenant isolation check: unseeded org sees 0 rows for monthly_revenue
      const emptyRes = await callMcp(
        {
          jsonrpc: "2.0",
          id: 99,
          method: "tools/call",
          params: {
            name: "answer_business_question",
            arguments: { question: "monthly_revenue" },
          },
        },
        emptyTenantToken
      );
      expect(emptyRes.status).toBe(200);
      expect(emptyRes.payload?.result?.isError).not.toBe(true);
      expect(
        (emptyRes.payload?.result?.structuredContent as { rowCount: number }).rowCount
      ).toBe(0);
    }
  );
});
