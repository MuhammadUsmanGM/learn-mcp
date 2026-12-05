import { cimd } from "@better-auth/cimd";
import { mcp } from "@better-auth/mcp";
import { betterAuth } from "better-auth";
import { jwt, organization } from "better-auth/plugins";
import { createCimdMetadataFetcher } from "./cimd-fetch";

export type CompanyRole = "admin" | "member";

export interface AuthenticatedIdentity {
  userId: string;
  orgId: string;
  role: CompanyRole;
  email: string;
}

export function normalizeRole(rawRole: string | null | undefined): CompanyRole {
  const lower = (rawRole ?? "").toLowerCase();
  return lower === "admin" || lower === "owner" ? "admin" : "member";
}

function slugifyCompanyName(seed: string): string {
  const base = seed
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
  return `${base || "company"}-${crypto.randomUUID().slice(0, 6)}`;
}

/**
 * Ensures every user belongs to at least one company (organization) in D1.
 * On first sign-up/sign-in, creates a personal company where the user is admin.
 */
export async function ensurePersonalOrganization(
  db: D1Database,
  user: { id: string; name?: string | null; email?: string | null }
): Promise<{ orgId: string; role: CompanyRole }> {
  const existing = await db
    .prepare(
      "SELECT organizationId, role FROM member WHERE userId = ? ORDER BY createdAt ASC LIMIT 1"
    )
    .bind(user.id)
    .first<{ organizationId: string; role: string }>();

  if (existing) {
    return {
      orgId: existing.organizationId,
      role: normalizeRole(existing.role),
    };
  }

  const orgId = `org_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
  const memberId = `mem_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
  const displayName =
    user.name?.trim() || user.email?.split("@")[0] || "Personal";
  const orgName = `${displayName}'s Company`;
  const slug = slugifyCompanyName(displayName);
  const now = new Date().toISOString();

  await db.batch([
    db
      .prepare(
        "INSERT INTO organization (id, name, slug, createdAt) VALUES (?, ?, ?, ?)"
      )
      .bind(orgId, orgName, slug, now),
    db
      .prepare(
        "INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)"
      )
      .bind(memberId, orgId, user.id, "admin", now),
  ]);

  return { orgId, role: "admin" };
}

/**
 * Re-checks membership and live role against D1 on every MCP request so
 * demotions or removals take effect immediately on the next tool call.
 */
export async function resolveLiveMembership(
  db: D1Database,
  userId: string,
  orgId: string
): Promise<AuthenticatedIdentity | null> {
  const row = await db
    .prepare(
      `SELECT m.organizationId AS orgId, m.role AS role, u.email AS email
       FROM member m
       JOIN user u ON u.id = m.userId
       WHERE m.userId = ? AND m.organizationId = ?
       LIMIT 1`
    )
    .bind(userId, orgId)
    .first<{ orgId: string; role: string; email: string }>();

  if (!row) return null;

  return {
    userId,
    orgId: row.orgId,
    role: normalizeRole(row.role),
    email: row.email,
  };
}

export async function listCompanyMembersFromDb(
  db: D1Database,
  orgId: string
): Promise<Array<{ userId: string; name: string; email: string; role: CompanyRole }>> {
  const result = await db
    .prepare(
      `SELECT u.id AS userId, u.name AS name, u.email AS email, m.role AS role
       FROM member m
       JOIN user u ON u.id = m.userId
       WHERE m.organizationId = ?
       ORDER BY u.email ASC`
    )
    .bind(orgId)
    .all<{ userId: string; name: string; email: string; role: string }>();

  return (result.results ?? []).map((row) => ({
    userId: row.userId,
    name: row.name,
    email: row.email,
    role: normalizeRole(row.role),
  }));
}

export function resolveBaseUrl(env: Env, requestUrl?: string): string {
  if (env.BETTER_AUTH_URL && env.BETTER_AUTH_URL.trim().length > 0) {
    return env.BETTER_AUTH_URL.replace(/\/+$/, "");
  }
  if (requestUrl) {
    return new URL(requestUrl).origin;
  }
  return "http://localhost:8787";
}

export function createAuth(env: Env, requestUrl?: string) {
  const baseURL = resolveBaseUrl(env, requestUrl);
  const resource = `${baseURL}/mcp`;

  return betterAuth({
    database: env.AUTH_DB,
    secret: env.BETTER_AUTH_SECRET,
    baseURL,
    trustedOrigins: [
      baseURL,
      "https://claude.ai",
      "https://chatgpt.com",
      "http://localhost:6274",
      "http://localhost:8787",
    ],
    emailAndPassword: {
      enabled: true,
    },
    databaseHooks: {
      user: {
        create: {
          after: async (user) => {
            await ensurePersonalOrganization(env.AUTH_DB, user);
          },
        },
      },
    },
    plugins: [
      jwt(),
      organization(),
      mcp({
        loginPage: "/sign-in",
        consentPage: "/consent",
        resource,
        allowDynamicClientRegistration: true,
        allowUnauthenticatedClientRegistration: true,
        scopes: ["openid", "profile", "email", "offline_access", "mcp:tools"],
        customAccessTokenClaims: async ({ user }) => {
          if (!user?.id) return {};
          const selected = await env.AUTH_DB.prepare(
            `SELECT s.activeOrganizationId AS orgId
             FROM session s
             JOIN member m
               ON m.organizationId = s.activeOrganizationId
              AND m.userId = s.userId
             WHERE s.userId = ?
               AND s.activeOrganizationId IS NOT NULL
             ORDER BY s.updatedAt DESC
             LIMIT 1`
          )
            .bind(user.id)
            .first<{ orgId: string }>();

          if (selected?.orgId) {
            return { org_id: selected.orgId };
          }

          const { orgId } = await ensurePersonalOrganization(env.AUTH_DB, user);
          return {
            org_id: orgId,
          };
        },
      }),
      cimd({
        fetchClientMetadataResource: createCimdMetadataFetcher(),
        metadataProfile: "mcp-2026-07-28",
      }),
    ],
  });
}
