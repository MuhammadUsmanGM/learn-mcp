import { LATEST_PROTOCOL_VERSION } from "@modelcontextprotocol/server";
import { env, exports } from "cloudflare:workers";
import { SignJWT, exportJWK, generateKeyPair } from "jose";
import { beforeAll, describe, expect, it } from "vitest";
import { createCimdMetadataFetcher } from "../src/cimd-fetch";

interface ToolDef {
  name: string;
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
const KEY_ID = "step06-test-eddsa-1";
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
    ).bind("user_admin", "Alice Admin", "alice@alpha.test", now, now),
    env.AUTH_DB.prepare(
      `INSERT OR REPLACE INTO "user" (id, name, email, emailVerified, createdAt, updatedAt)
       VALUES (?, ?, ?, 1, ?, ?)`
    ).bind("user_member", "Bob Member", "bob@alpha.test", now, now),
    env.AUTH_DB.prepare(
      `INSERT OR REPLACE INTO "organization" (id, name, slug, createdAt)
       VALUES (?, ?, ?, ?)`
    ).bind("org_alpha", "Alpha Co", "alpha-co", now),
    env.AUTH_DB.prepare(
      `INSERT OR REPLACE INTO "member" (id, organizationId, userId, role, createdAt)
       VALUES (?, ?, ?, ?, ?)`
    ).bind("mem_a", "org_alpha", "user_admin", "admin", now),
    env.AUTH_DB.prepare(
      `INSERT OR REPLACE INTO "member" (id, organizationId, userId, role, createdAt)
       VALUES (?, ?, ?, ?, ?)`
    ).bind("mem_b", "org_alpha", "user_member", "member", now),
  ]);
}

async function mintAccessToken(sub: string, orgId: string): Promise<string> {
  return new SignJWT({
    org_id: orgId,
    scope: "openid profile email mcp:tools",
    azp: "test-client",
  })
    .setProtectedHeader({ alg: "EdDSA", kid: KEY_ID })
    .setIssuer(`${BASE_URL}/api/auth`)
    .setAudience(RESOURCE_URL)
    .setSubject(sub)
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
    if (!dataLine) throw new Error(`Missing SSE data line: ${raw}`);
    payload = JSON.parse(dataLine.slice("data:".length).trim()) as JsonRpcResponse;
  } else {
    payload = (await response.json()) as JsonRpcResponse;
  }

  return { status: response.status, headers: response.headers, payload };
}

describe("learn-mcp-step-06", () => {
  beforeAll(async () => {
    await applyTestMigrations();
    await seedAuthKeyAndUsers();
  });

  it("exposes health metadata and protects /mcp with 401 + WWW-Authenticate", async () => {
    const health = await exports.default.fetch(`${BASE_URL}/`);
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({
      ok: true,
      server: "learn-mcp-step-06",
      mcpEndpoint: "/mcp",
      authEnabled: true,
      businessDatabase: "neon-postgres-hyperdrive-rls",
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

  it("exposes all 7 production tools with proper annotations and zero tenant/SQL inputs", async () => {
    const token = await mintAccessToken("user_admin", "org_alpha");
    const { status, payload } = await callMcp(
      { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} },
      token
    );

    expect(status).toBe(200);
    const tools = payload?.result?.tools ?? [];
    const byName = new Map(tools.map((t) => [t.name, t]));
    expect([...byName.keys()].sort()).toEqual([
      "answer_business_question",
      "compare_designs",
      "create_order",
      "describe_schema",
      "get_sales_summary",
      "list_company_members",
      "list_orders",
    ]);

    expect(byName.get("list_orders")?.annotations?.readOnlyHint).toBe(true);
    expect(byName.get("get_sales_summary")?.annotations?.readOnlyHint).toBe(true);
    expect(byName.get("create_order")?.annotations?.readOnlyHint).toBe(false);
    expect(byName.get("create_order")?.annotations?.destructiveHint).toBe(false);

    const forbidden = new Set([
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
      for (const prop of Object.keys(tool.inputSchema?.properties ?? {})) {
        expect(forbidden.has(prop)).toBe(false);
      }
    }
  });

  it("verifies forced RLS migration (ENABLE + FORCE, USING + WITH CHECK, NOBYPASSRLS, REVOKE TRUNCATE)", () => {
    const rlsSql = (env as unknown as { TEST_RLS_SQL: string }).TEST_RLS_SQL;

    expect(rlsSql).toContain("NOBYPASSRLS");
    expect(rlsSql).toContain("REVOKE TRUNCATE");

    const tables = [
      "public.customers",
      "public.categories",
      "public.products",
      "public.orders",
      "public.order_items",
      "staging.flat_sales",
    ];
    for (const table of tables) {
      expect(rlsSql).toMatch(new RegExp(`ALTER TABLE ${table}\\s+ENABLE ROW LEVEL SECURITY`));
      expect(rlsSql).toMatch(new RegExp(`ALTER TABLE ${table}\\s+FORCE\\s+ROW LEVEL SECURITY`));
    }

    const usingCount = (
      rlsSql.match(/USING\s*\(org_id\s*=\s*current_setting\('app\.tenant_id',\s*true\)\)/g) ?? []
    ).length;
    const checkCount = (
      rlsSql.match(/WITH CHECK\s*\(org_id\s*=\s*current_setting\('app\.tenant_id',\s*true\)\)/g) ?? []
    ).length;
    expect(usingCount).toBe(6);
    expect(checkCount).toBe(6);
  });

  it("static query check: every business SQL query filters explicitly on org_id and forTenant sets app.tenant_id transaction-locally", () => {
    const dbSrc = (env as unknown as { TEST_DB_SRC: string }).TEST_DB_SRC;
    const orderSrc = (env as unknown as { TEST_ORDER_QUERIES_SRC: string }).TEST_ORDER_QUERIES_SRC;
    const salesSrc = (env as unknown as { TEST_SALES_QUERIES_SRC: string }).TEST_SALES_QUERIES_SRC;

    // Single transaction helper sets app.tenant_id locally (true) inside READ COMMITTED
    expect(dbSrc).toContain("BEGIN ISOLATION LEVEL READ COMMITTED");
    expect(dbSrc).toContain("set_config('app.tenant_id', $1, true)");
    expect(dbSrc).toContain("env.DB?.connectionString");
    expect(dbSrc).not.toContain("DATABASE_URL");

    // Static check that catches a missing WHERE org_id (which RLS alone would mask in a matrix)
    expect(orderSrc).toContain("o.org_id = $1");
    expect(orderSrc).toContain("FROM public.customers WHERE org_id = $1");
    expect(orderSrc).toContain("WHERE org_id = $1 AND id = ANY($2::text[])");
    expect(orderSrc).toContain("INSERT INTO public.orders (org_id,");
    expect(orderSrc).toContain("INSERT INTO public.order_items (org_id,");

    expect(salesSrc).toContain("WHERE o.org_id = $1");
    expect(salesSrc).toContain("WHERE cu.org_id = $1");
    expect(salesSrc).toContain("WHERE c.org_id = $1");
    expect(salesSrc).toContain("WHERE p.org_id = $1");
  });

  it("enforces admin role on list_company_members and keeps CIMD redirect protection", async () => {
    const memberToken = await mintAccessToken("user_member", "org_alpha");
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
      new Response(null, { status: 307, headers: { Location: "https://evil.test" } })) as typeof fetch;
    await expect(
      createCimdMetadataFetcher(fakeRedirect)("https://chatgpt.com/oauth/client.json")
    ).rejects.toThrow("refused redirect (307)");
  });
});
