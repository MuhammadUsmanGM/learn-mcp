import { LATEST_PROTOCOL_VERSION } from "@modelcontextprotocol/server";
import { env, exports } from "cloudflare:workers";
import { SignJWT, exportJWK, generateKeyPair } from "jose";
import { beforeAll, describe, expect, it } from "vitest";
import { createCimdMetadataFetcher } from "../src/cimd-fetch";

interface JsonRpcResponse {
  jsonrpc: string;
  id: number | string;
  result?: {
    tools?: Array<{ name: string }>;
    contents?: Array<{ uri: string; text?: string }>;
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
const KEY_ID = "test-key-eddsa-1";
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
    ).bind("user_alice", "Alice Admin", "alice@alpha.test", now, now),
    env.AUTH_DB.prepare(
      `INSERT OR REPLACE INTO "user" (id, name, email, emailVerified, createdAt, updatedAt)
       VALUES (?, ?, ?, 1, ?, ?)`
    ).bind("user_bob", "Bob Member", "bob@alpha.test", now, now),
    env.AUTH_DB.prepare(
      `INSERT OR REPLACE INTO "user" (id, name, email, emailVerified, createdAt, updatedAt)
       VALUES (?, ?, ?, 1, ?, ?)`
    ).bind("user_carol", "Carol Admin", "carol@beta.test", now, now),
    env.AUTH_DB.prepare(
      `INSERT OR REPLACE INTO "organization" (id, name, slug, createdAt)
       VALUES (?, ?, ?, ?)`
    ).bind("org_alpha", "Alpha Distributors", "alpha-dist", now),
    env.AUTH_DB.prepare(
      `INSERT OR REPLACE INTO "organization" (id, name, slug, createdAt)
       VALUES (?, ?, ?, ?)`
    ).bind("org_beta", "Beta Retail", "beta-retail", now),
    env.AUTH_DB.prepare(
      `INSERT OR REPLACE INTO "member" (id, organizationId, userId, role, createdAt)
       VALUES (?, ?, ?, ?, ?)`
    ).bind("mem_alice", "org_alpha", "user_alice", "admin", now),
    env.AUTH_DB.prepare(
      `INSERT OR REPLACE INTO "member" (id, organizationId, userId, role, createdAt)
       VALUES (?, ?, ?, ?, ?)`
    ).bind("mem_bob", "org_alpha", "user_bob", "member", now),
    env.AUTH_DB.prepare(
      `INSERT OR REPLACE INTO "member" (id, organizationId, userId, role, createdAt)
       VALUES (?, ?, ?, ?, ?)`
    ).bind("mem_carol", "org_beta", "user_carol", "admin", now),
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

describe("learn-mcp-step-04", () => {
  beforeAll(async () => {
    await applyTestMigrations();
    await seedAuthKeyAndUsers();
  });

  it("exposes health check and OAuth protected-resource + authorization-server discovery metadata", async () => {
    const health = await exports.default.fetch(`${BASE_URL}/`);
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({
      ok: true,
      server: "learn-mcp-step-04",
      mcpEndpoint: "/mcp",
      authEnabled: true,
    });

    const prm = await exports.default.fetch(
      `${BASE_URL}/.well-known/oauth-protected-resource/mcp`
    );
    expect(prm.status).toBe(200);
    const prmJson = (await prm.json()) as {
      resource: string;
      authorization_servers: string[];
    };
    expect(prmJson.resource).toBe(RESOURCE_URL);
    expect(prmJson.authorization_servers.length).toBeGreaterThan(0);

    const asMeta = await exports.default.fetch(
      `${BASE_URL}/.well-known/oauth-authorization-server/api/auth`
    );
    expect(asMeta.status).toBe(200);
    const asJson = (await asMeta.json()) as {
      authorization_endpoint: string;
      token_endpoint: string;
      jwks_uri: string;
    };
    expect(asJson.authorization_endpoint).toContain("/oauth2/authorize");
    expect(asJson.token_endpoint).toContain("/oauth2/token");
    expect(asJson.jwks_uri).toContain("/jwks");
  });

  it("rejects unauthenticated, invalid, and wrong-audience tokens on /mcp with 401 and WWW-Authenticate", async () => {
    const unauth = await callMcp({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/list",
      params: {},
    });
    expect(unauth.status).toBe(401);
    expect(unauth.headers.get("www-authenticate")).toContain("resource_metadata=");

    const invalid = await callMcp(
      { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} },
      "not-a-valid-jwt"
    );
    expect(invalid.status).toBe(401);

    const wrongAudienceToken = await mintAccessToken({
      sub: "user_alice",
      orgId: "org_alpha",
      aud: "https://other-mcp-server.example.com/mcp",
    });
    const wrongAud = await callMcp(
      { jsonrpc: "2.0", id: 3, method: "tools/list", params: {} },
      wrongAudienceToken
    );
    expect(wrongAud.status).toBe(401);
  });

  it("isolates notes per company and user across tools and resources", async () => {
    const aliceToken = await mintAccessToken({
      sub: "user_alice",
      orgId: "org_alpha",
    });
    const bobToken = await mintAccessToken({
      sub: "user_bob",
      orgId: "org_alpha",
    });

    const created = await callMcp(
      {
        jsonrpc: "2.0",
        id: 10,
        method: "tools/call",
        params: {
          name: "create_note",
          arguments: {
            account: "Karachi Foods",
            title: "Alice Private Pricing",
            body: "Confidential 12% margin floor for Alice.",
            tag: "pricing",
          },
        },
      },
      aliceToken
    );
    expect(created.status).toBe(200);
    const aliceNoteId = (
      created.payload?.result?.structuredContent as { note: { id: string } }
    ).note.id;

    // Bob in the same org cannot list, read, resource-read, or delete Alice's note
    const bobList = await callMcp(
      {
        jsonrpc: "2.0",
        id: 11,
        method: "tools/call",
        params: { name: "list_notes", arguments: {} },
      },
      bobToken
    );
    expect(bobList.status).toBe(200);
    expect(
      (bobList.payload?.result?.structuredContent as { count: number }).count
    ).toBe(0);

    const bobGet = await callMcp(
      {
        jsonrpc: "2.0",
        id: 12,
        method: "tools/call",
        params: { name: "get_note", arguments: { id: aliceNoteId } },
      },
      bobToken
    );
    expect(bobGet.status).toBe(200);
    expect(bobGet.payload?.result?.isError).toBe(true);

    const bobResource = await callMcp(
      {
        jsonrpc: "2.0",
        id: 13,
        method: "resources/read",
        params: { uri: `note://${aliceNoteId}` },
      },
      bobToken
    );
    expect(bobResource.status).toBe(200);
    expect(bobResource.payload?.error).toBeDefined();

    const bobDelete = await callMcp(
      {
        jsonrpc: "2.0",
        id: 14,
        method: "tools/call",
        params: { name: "delete_note", arguments: { id: aliceNoteId } },
      },
      bobToken
    );
    expect(bobDelete.status).toBe(200);
    expect(bobDelete.payload?.result?.isError).toBe(true);

    // Alice can still read her own note
    const aliceGet = await callMcp(
      {
        jsonrpc: "2.0",
        id: 15,
        method: "tools/call",
        params: { name: "get_note", arguments: { id: aliceNoteId } },
      },
      aliceToken
    );
    expect(aliceGet.status).toBe(200);
    expect(aliceGet.payload?.result?.isError).not.toBe(true);
    expect(aliceGet.payload?.result?.content?.[0]?.text).toContain("12% margin floor");
  });

  it("enforces live D1 admin role checks on list_company_members and isolates companies", async () => {
    const aliceToken = await mintAccessToken({
      sub: "user_alice",
      orgId: "org_alpha",
    });
    const bobToken = await mintAccessToken({
      sub: "user_bob",
      orgId: "org_alpha",
    });
    const carolToken = await mintAccessToken({
      sub: "user_carol",
      orgId: "org_beta",
    });

    // Member Bob is denied with 403-style error
    const bobCall = await callMcp(
      {
        jsonrpc: "2.0",
        id: 20,
        method: "tools/call",
        params: { name: "list_company_members", arguments: {} },
      },
      bobToken
    );
    expect(bobCall.status).toBe(200);
    expect(bobCall.payload?.result?.isError).toBe(true);
    expect(bobCall.payload?.result?.content?.[0]?.text).toContain("403");

    // Admin Alice sees only Alpha members (never Carol from Beta)
    const aliceCall = await callMcp(
      {
        jsonrpc: "2.0",
        id: 21,
        method: "tools/call",
        params: { name: "list_company_members", arguments: {} },
      },
      aliceToken
    );
    expect(aliceCall.status).toBe(200);
    expect(aliceCall.payload?.result?.isError).not.toBe(true);
    const alphaMembers = (
      aliceCall.payload?.result?.structuredContent as {
        orgId: string;
        members: Array<{ email: string }>;
      }
    );
    expect(alphaMembers.orgId).toBe("org_alpha");
    expect(alphaMembers.members.map((m) => m.email)).toEqual([
      "alice@alpha.test",
      "bob@alpha.test",
    ]);

    // Admin Carol sees only Beta members
    const carolCall = await callMcp(
      {
        jsonrpc: "2.0",
        id: 22,
        method: "tools/call",
        params: { name: "list_company_members", arguments: {} },
      },
      carolToken
    );
    expect(carolCall.status).toBe(200);
    const betaMembers = (
      carolCall.payload?.result?.structuredContent as {
        orgId: string;
        members: Array<{ email: string }>;
      }
    );
    expect(betaMembers.orgId).toBe("org_beta");
    expect(betaMembers.members.map((m) => m.email)).toEqual(["carol@beta.test"]);

    // Live demotion check: demoting Alice in D1 blocks her immediately even with the same token
    await env.AUTH_DB.prepare(
      `UPDATE "member" SET role = 'member' WHERE userId = 'user_alice' AND organizationId = 'org_alpha'`
    ).run();

    const demotedCall = await callMcp(
      {
        jsonrpc: "2.0",
        id: 23,
        method: "tools/call",
        params: { name: "list_company_members", arguments: {} },
      },
      aliceToken
    );
    expect(demotedCall.status).toBe(200);
    expect(demotedCall.payload?.result?.isError).toBe(true);
    expect(demotedCall.payload?.result?.content?.[0]?.text).toContain("403");

    // Restore Alice as admin
    await env.AUTH_DB.prepare(
      `UPDATE "member" SET role = 'admin' WHERE userId = 'user_alice' AND organizationId = 'org_alpha'`
    ).run();
  });

  it("CIMD fetcher rejects all redirect statuses (301/302/303/307/308) and allows 304 Not Modified", async () => {
    for (const status of [301, 302, 303, 307, 308]) {
      const fakeFetch = (async () =>
        new Response(null, {
          status,
          headers: { Location: "https://evil.example.com/client.json" },
        })) as typeof fetch;

      const fetcher = createCimdMetadataFetcher(fakeFetch);
      await expect(
        fetcher("https://chatgpt.com/oauth/client.json")
      ).rejects.toThrow(`refused redirect (${status})`);
    }

    const notModifiedFetch = (async () =>
      new Response(null, { status: 304 })) as typeof fetch;
    const allow304Fetcher = createCimdMetadataFetcher(notModifiedFetch);
    const res304 = await allow304Fetcher(
      "https://chatgpt.com/oauth/client.json",
      { headers: { "If-None-Match": '"v1"' } }
    );
    expect(res304.status).toBe(304);

    // Also blocks non-HTTPS and private hosts
    await expect(
      allow304Fetcher("http://chatgpt.com/oauth/client.json")
    ).rejects.toThrow("HTTPS");
    await expect(
      allow304Fetcher("https://169.254.169.254/latest/meta-data/")
    ).rejects.toThrow("not allowed");
  });
});
