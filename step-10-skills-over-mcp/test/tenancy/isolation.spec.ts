import { LATEST_PROTOCOL_VERSION } from "@modelcontextprotocol/server";
import { env, exports } from "cloudflare:workers";
import { SignJWT, exportJWK, generateKeyPair } from "jose";
import { beforeAll, describe, expect, it } from "vitest";
import { resolveTenantHyperdrive } from "../../src/db";
import {
  type TenantContext,
  createTenantEnvelope,
  resolveTenantContext,
  tenantKey,
  tenantObjectName,
} from "../../src/tenant";

interface TestBindings {
  TEST_MIGRATIONS: Array<{ name: string; queries: string[] }>;
  TEST_RLS_SQL: string;
  TEST_ORDER_QUERIES_SRC: string;
  TEST_SALES_QUERIES_SRC: string;
  TEST_COMPANY_SETTINGS_SRC: string;
  TEST_DB_SRC: string;
  TEST_SERVER_SRC: string;
}

const testEnv = env as Env & TestBindings;
const BASE_URL = "http://localhost:8787";
const RESOURCE_URL = `${BASE_URL}/mcp`;
const KEY_ID = "step10-test-eddsa-1";
let privateSigningKey: CryptoKey;

const workerFetch = (url: string, init?: RequestInit) =>
  exports.default.fetch(url, init);

async function applyTestMigrations() {
  for (const migration of testEnv.TEST_MIGRATIONS) {
    for (const query of migration.queries) {
      await env.AUTH_DB.prepare(query).run();
    }
  }
}

async function seedJwks() {
  // Let Better Auth generate its own encrypted JWKS key first for getSession()
  const jwksRes = await workerFetch(`${BASE_URL}/api/auth/jwks`);
  expect(jwksRes.status).toBe(200);

  const { publicKey, privateKey } = await generateKeyPair("EdDSA", {
    crv: "Ed25519",
    extractable: true,
  });
  privateSigningKey = privateKey;

  const publicJwk = await exportJWK(publicKey);
  const privateJwk = await exportJWK(privateKey);
  // Older createdAt so Better Auth signs session JWTs with its own encrypted key,
  // while requireMcpAuth verifies our test tokens by kid=KEY_ID.
  const olderTimestamp = "2020-01-01T00:00:00.000Z";

  await env.AUTH_DB.prepare(
    `INSERT OR REPLACE INTO "jwks" (id, publicKey, privateKey, createdAt, alg, crv)
     VALUES (?, ?, ?, ?, ?, ?)`
  )
    .bind(
      KEY_ID,
      JSON.stringify(publicJwk),
      JSON.stringify(privateJwk),
      olderTimestamp,
      "EdDSA",
      "Ed25519"
    )
    .run();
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

function extractCookieHeader(res: Response): string {
  const cookies =
    typeof res.headers.getSetCookie === "function"
      ? res.headers.getSetCookie()
      : (res.headers.get("set-cookie") ?? "").split(/,(?=\s*[^;,]+=)/);
  return cookies
    .map((chunk) => chunk.split(";")[0]?.trim())
    .filter(Boolean)
    .join("; ");
}

async function signUpUser(
  email: string,
  name: string,
  password = "Password123!"
): Promise<{
  token: string;
  userId: string;
  orgId: string;
  cookie: string;
}> {
  const signUpRes = await workerFetch(`${BASE_URL}/api/auth/sign-up/email`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name, email, password }),
  });
  expect(signUpRes.status).toBe(200);
  const signUpData = (await signUpRes.json()) as { user: { id: string } };
  const cookie = extractCookieHeader(signUpRes);
  if (!cookie) {
    throw new Error(
      `Missing Set-Cookie on sign-up: ${JSON.stringify(Object.fromEntries(signUpRes.headers.entries()))}`
    );
  }

  const orgRow = await env.AUTH_DB.prepare(
    "SELECT organizationId FROM member WHERE userId = ? LIMIT 1"
  )
    .bind(signUpData.user.id)
    .first<{ organizationId: string }>();
  expect(orgRow?.organizationId).toBeTruthy();

  const token = await mintAccessToken(signUpData.user.id, orgRow!.organizationId);

  return {
    token,
    userId: signUpData.user.id,
    orgId: orgRow!.organizationId,
    cookie,
  };
}

async function callMcp(
  token: string,
  method: string,
  params: Record<string, unknown> = {},
  id = 1
): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await workerFetch(RESOURCE_URL, {
    method: "POST",
    headers: {
      Host: "localhost:8787",
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": LATEST_PROTOCOL_VERSION,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id,
      method,
      params,
    }),
  });
  const text = await res.text();
  if (text.startsWith("event:")) {
    const dataLine = text
      .split("\n")
      .find((line: string) => line.startsWith("data:"))
      ?.replace(/^data:\s*/, "");
    return {
      status: res.status,
      body: dataLine ? (JSON.parse(dataLine) as Record<string, unknown>) : {},
    };
  }
  return {
    status: res.status,
    body: text ? (JSON.parse(text) as Record<string, unknown>) : {},
  };
}

describe("Step 10 — Multi-Tenant Isolation & Architecture Suite", () => {
  let companyA: { token: string; userId: string; orgId: string; cookie: string };
  let companyB: { token: string; userId: string; orgId: string; cookie: string };

  beforeAll(async () => {
    await applyTestMigrations();
    await seedJwks();

    const now = new Date().toISOString();

    // Company A: shared-tier distributor
    companyA = await signUpUser(
      "ayesha.shared@company-a.test",
      "Ayesha Shared"
    );
    await env.AUTH_DB.prepare(
      "INSERT OR REPLACE INTO tenants (org_id, tier, db_binding, created_at) VALUES (?, 'shared', 'DB', ?)"
    )
      .bind(companyA.orgId, now)
      .run();

    // Company B: dedicated-tier enterprise retailer
    companyB = await signUpUser(
      "bilal.enterprise@company-b.test",
      "Bilal Enterprise"
    );
    await env.AUTH_DB.prepare(
      "INSERT OR REPLACE INTO tenants (org_id, tier, db_binding, created_at) VALUES (?, 'dedicated', 'DB_DEDICATED', ?)"
    )
      .bind(companyB.orgId, now)
      .run();
  });

  it("tenant helpers produce disjoint KV keys, DO names, and serializable envelopes", () => {
    const ctxA: TenantContext = {
      orgId: companyA.orgId,
      userId: companyA.userId,
      role: "admin",
      tier: "shared",
      dbBinding: "DB",
      email: "ayesha.shared@company-a.test",
      requestId: "req-1",
    };
    const ctxB: TenantContext = {
      orgId: companyB.orgId,
      userId: companyB.userId,
      role: "admin",
      tier: "dedicated",
      dbBinding: "DB_DEDICATED",
      email: "bilal.enterprise@company-b.test",
      requestId: "req-2",
    };

    const keyA = tenantKey(ctxA, "settings");
    const keyB = tenantKey(ctxB, "settings");
    expect(keyA).toBe(`org:${companyA.orgId}:settings`);
    expect(keyB).toBe(`org:${companyB.orgId}:settings`);
    expect(keyA).not.toBe(keyB);

    expect(tenantObjectName(ctxA)).toBe(
      `org:${companyA.orgId}:user:${companyA.userId}`
    );
    expect(tenantObjectName(ctxB, "draft")).toBe(
      `org:${companyB.orgId}:user:${companyB.userId}:draft`
    );

    expect(createTenantEnvelope(ctxA)).toEqual({
      orgId: companyA.orgId,
      userId: companyA.userId,
      requestId: "req-1",
    });

    // Rejects delimiter injection or empty segments
    expect(() => tenantKey({ orgId: "org:evil" }, "settings")).toThrow();
    expect(() => tenantKey(ctxA)).toThrow();
    expect(() => tenantObjectName({ orgId: "", userId: "u1" })).toThrow();
  });

  it("tenant router selects DB for shared tier and DB_DEDICATED for dedicated enterprise tier", async () => {
    const resolvedA = await resolveTenantContext(
      env.AUTH_DB,
      companyA.userId,
      companyA.orgId
    );
    const resolvedB = await resolveTenantContext(
      env.AUTH_DB,
      companyB.userId,
      companyB.orgId
    );

    expect(resolvedA?.tier).toBe("shared");
    expect(resolvedA?.dbBinding).toBe("DB");
    expect(resolvedB?.tier).toBe("dedicated");
    expect(resolvedB?.dbBinding).toBe("DB_DEDICATED");

    const bindingA = resolveTenantHyperdrive(env, resolvedA!);
    const bindingB = resolveTenantHyperdrive(env, resolvedB!);
    expect(bindingA).toBe(env.DB);
    expect(bindingB).toBe(env.DB_DEDICATED);
    expect(bindingA.connectionString).not.toBe(bindingB.connectionString);
  });

  it("isolates KV settings per company using tenantKey", async () => {
    const keyA = tenantKey({ orgId: companyA.orgId }, "settings");
    const keyB = tenantKey({ orgId: companyB.orgId }, "settings");

    await env.SETTINGS_CACHE.put(
      keyA,
      JSON.stringify({
        orgId: companyA.orgId,
        currency: "PKR",
        fiscalYearStartMonth: 7,
        salesThresholdPkr: 150000,
        updatedAt: "2026-12-05T00:00:00.000Z",
      })
    );
    await env.SETTINGS_CACHE.put(
      keyB,
      JSON.stringify({
        orgId: companyB.orgId,
        currency: "USD",
        fiscalYearStartMonth: 1,
        salesThresholdPkr: 500000,
        updatedAt: "2026-12-05T00:00:00.000Z",
      })
    );

    const resA = await callMcp(companyA.token, "tools/call", {
      name: "get_company_settings",
      arguments: {},
    });
    const resB = await callMcp(companyB.token, "tools/call", {
      name: "get_company_settings",
      arguments: {},
    });

    expect(resA.status).toBe(200);
    expect(resB.status).toBe(200);

    const textA = JSON.stringify(resA.body);
    const textB = JSON.stringify(resB.body);
    expect(textA).toContain("PKR");
    expect(textA).not.toContain("USD");
    expect(textA).toContain(companyA.orgId);
    expect(textA).not.toContain(companyB.orgId);

    expect(textB).toContain("USD");
    expect(textB).not.toContain(companyA.orgId);
    expect(textB).toContain(companyB.orgId);
  });

  it("blocks switching to a company the user does not belong to", async () => {
    const res = await workerFetch(`${BASE_URL}/api/select-company`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: companyA.cookie,
      },
      body: JSON.stringify({ orgId: companyB.orgId }),
    });
    expect(res.status).toBe(403);

    // A forged token claiming Company B's org_id for Company A's user is also rejected (403)
    const crossCompanyToken = await mintAccessToken(
      companyA.userId,
      companyB.orgId
    );
    const crossRes = await callMcp(crossCompanyToken, "tools/call", {
      name: "list_my_companies",
      arguments: {},
    });
    expect(crossRes.status).toBe(403);
    expect(JSON.stringify(crossRes.body)).toContain("access_denied");
  });

  it("enforces admin role, invitation email matching, demotion, and immediate removal", async () => {
    // 1. Company A admin invites Sara as a member
    const inviteRes = await callMcp(companyA.token, "tools/call", {
      name: "invite_member",
      arguments: { email: "sara.member@company-a.test", role: "member" },
    });
    expect(inviteRes.status).toBe(200);
    const inviteResult = inviteRes.body.result as {
      isError?: boolean;
      structuredContent?: { invitationId: string };
    };
    expect(inviteResult.isError).toBeFalsy();
    const invitationId = inviteResult.structuredContent!.invitationId;
    expect(invitationId).toMatch(/^inv_/);

    // 2. Company B user tries to steal/accept Sara's invitation -> 403
    const hijackRes = await workerFetch(`${BASE_URL}/api/accept-invite`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: companyB.cookie,
      },
      body: JSON.stringify({ invitationId }),
    });
    expect(hijackRes.status).toBe(403);

    // 3. Sara signs up, accepts invitation, selects Company A, and gets a Company A token
    const sara = await signUpUser("sara.member@company-a.test", "Sara Member");
    const acceptRes = await workerFetch(`${BASE_URL}/api/accept-invite`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: sara.cookie,
      },
      body: JSON.stringify({ invitationId }),
    });
    expect(acceptRes.status).toBe(200);

    const selectRes = await workerFetch(`${BASE_URL}/api/select-company`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: sara.cookie,
      },
      body: JSON.stringify({ orgId: companyA.orgId }),
    });
    expect(selectRes.status).toBe(200);

    const saraCompanyAToken = await mintAccessToken(sara.userId, companyA.orgId);

    // 4. Sara (member) calls admin-only tools -> 403 error
    const memberUpdate = await callMcp(saraCompanyAToken, "tools/call", {
      name: "update_company_settings",
      arguments: { currency: "EUR" },
    });
    expect(memberUpdate.status).toBe(200);
    expect((memberUpdate.body.result as { isError?: boolean }).isError).toBe(
      true
    );
    expect(JSON.stringify(memberUpdate.body)).toContain("Forbidden (403)");

    const memberInvite = await callMcp(saraCompanyAToken, "tools/call", {
      name: "invite_member",
      arguments: { email: "intruder@evil.test", role: "admin" },
    });
    expect((memberInvite.body.result as { isError?: boolean }).isError).toBe(
      true
    );
    expect(JSON.stringify(memberInvite.body)).toContain("Forbidden (403)");

    // 5. Promote Sara to admin, then demote back to member -> demotion takes effect immediately
    await env.AUTH_DB.prepare(
      "UPDATE member SET role = 'admin' WHERE userId = ? AND organizationId = ?"
    )
      .bind(sara.userId, companyA.orgId)
      .run();
    const asAdmin = await callMcp(saraCompanyAToken, "tools/call", {
      name: "list_company_members",
      arguments: {},
    });
    expect((asAdmin.body.result as { isError?: boolean }).isError).toBeFalsy();

    await env.AUTH_DB.prepare(
      "UPDATE member SET role = 'member' WHERE userId = ? AND organizationId = ?"
    )
      .bind(sara.userId, companyA.orgId)
      .run();
    const afterDemote = await callMcp(saraCompanyAToken, "tools/call", {
      name: "list_company_members",
      arguments: {},
    });
    expect((afterDemote.body.result as { isError?: boolean }).isError).toBe(
      true
    );
    expect(JSON.stringify(afterDemote.body)).toContain("Forbidden (403)");

    // 6. Company A admin removes Sara -> Sara's existing token is immediately rejected with HTTP 403
    const removeRes = await callMcp(companyA.token, "tools/call", {
      name: "remove_member",
      arguments: { email: "sara.member@company-a.test" },
    });
    expect(
      (removeRes.body.result as { isError?: boolean }).isError
    ).toBeFalsy();

    const afterRemoval = await callMcp(saraCompanyAToken, "tools/call", {
      name: "list_my_companies",
      arguments: {},
    });
    expect(afterRemoval.status).toBe(403);
    expect(JSON.stringify(afterRemoval.body)).toContain("access_denied");
  });

  it("architecture check: no tool accepts orgId/userId/sql and no switch_company tool exists", async () => {
    const listRes = await callMcp(companyA.token, "tools/list", {});
    expect(listRes.status).toBe(200);
    const tools = (
      listRes.body.result as {
        tools: Array<{
          name: string;
          inputSchema?: { properties?: Record<string, unknown> };
        }>;
      }
    ).tools;

    const toolNames = tools.map((t) => t.name);
    expect(toolNames).toContain("list_my_companies");
    expect(toolNames).toContain("get_company_settings");
    expect(toolNames).toContain("update_company_settings");
    expect(toolNames).toContain("invite_member");
    expect(toolNames).toContain("remove_member");
    expect(toolNames).not.toContain("switch_company");

    const forbiddenInputs = new Set([
      "orgId",
      "org_id",
      "companyId",
      "company_id",
      "tenantId",
      "tenant_id",
      "userId",
      "user_id",
      "sql",
      "query",
    ]);

    for (const tool of tools) {
      const props = Object.keys(tool.inputSchema?.properties ?? {});
      for (const prop of props) {
        expect(
          forbiddenInputs.has(prop),
          `Tool "${tool.name}" must not accept "${prop}" as input`
        ).toBe(false);
      }
    }

    // Tool layer never branches on tier or dbBinding
    expect(testEnv.TEST_SERVER_SRC).not.toContain("DB_DEDICATED");
    expect(testEnv.TEST_SERVER_SRC).not.toContain('ctx.tier === "dedicated"');
  });

  it("forced RLS + transaction-local tenant binding + explicit org_id WHERE clauses cover all tables", () => {
    // 1. Transaction-local tenant setting in src/db.ts
    expect(testEnv.TEST_DB_SRC).toContain("BEGIN ISOLATION LEVEL READ COMMITTED");
    expect(testEnv.TEST_DB_SRC).toContain(
      "set_config('app.tenant_id', $1, true)"
    );
    expect(testEnv.TEST_DB_SRC).toContain("resolveTenantHyperdrive");

    // 2. Forced RLS + USING + WITH CHECK + REVOKE TRUNCATE on all 7 tenant tables
    const normalizedSql = testEnv.TEST_RLS_SQL.replace(/\s+/g, " ");
    const rlsTables = [
      "public.customers",
      "public.categories",
      "public.products",
      "public.orders",
      "public.order_items",
      "staging.flat_sales",
      "public.company_settings",
    ];
    for (const table of rlsTables) {
      expect(normalizedSql).toContain(
        `ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY`
      );
      expect(normalizedSql).toContain(
        `ALTER TABLE ${table} FORCE ROW LEVEL SECURITY`
      );
    }
    expect(normalizedSql).toContain("REVOKE TRUNCATE ON");
    expect(normalizedSql).toContain("REVOKE TRUNCATE ON public.company_settings");
    expect(normalizedSql).toContain("NOBYPASSRLS");
    expect(normalizedSql).toContain("WITH CHECK");

    // 3. Explicit org_id predicates in query modules (belt) backing forced RLS (suspenders)
    for (const src of [
      testEnv.TEST_ORDER_QUERIES_SRC,
      testEnv.TEST_SALES_QUERIES_SRC,
      testEnv.TEST_COMPANY_SETTINGS_SRC,
    ]) {
      expect(src).toContain("org_id");
    }
  });
});
