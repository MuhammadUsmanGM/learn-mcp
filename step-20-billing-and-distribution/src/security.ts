import { requireScopes } from "@modelcontextprotocol/server";
import type { TenantContext } from "./tenant";

export const MCP_SCOPES = {
  READ: "mcp:tools:read",
  WRITE: "mcp:tools:write",
  ADMIN: "mcp:tools:admin",
} as const;

export type McpScope = (typeof MCP_SCOPES)[keyof typeof MCP_SCOPES];

export interface TokenClaimsLike {
  iss?: unknown;
  aud?: unknown;
  exp?: unknown;
  sub?: unknown;
  scope?: unknown;
}

function normalizeUrl(url: string): string {
  return url.trim().replace(/\/+$/, "");
}

/**
 * Verifies that a token's issuer, audience (this MCP server's /mcp resource URL),
 * and expiry are all valid. Refuses tokens minted for another server or service.
 */
export function verifyTokenAudienceAndIssuer(
  claims: TokenClaimsLike,
  expectedIssuer: string,
  expectedAudience: string,
  nowSeconds: number = Math.floor(Date.now() / 1000)
): { ok: true } | { ok: false; error: string } {
  if (typeof claims.iss !== "string" || !claims.iss) {
    return { ok: false, error: "Token is missing issuer (iss)." };
  }

  if (normalizeUrl(claims.iss) !== normalizeUrl(expectedIssuer)) {
    return {
      ok: false,
      error: `Token issuer '${claims.iss}' does not match this server.`,
    };
  }

  const expectedAud = normalizeUrl(expectedAudience);
  const audiences = Array.isArray(claims.aud)
    ? claims.aud.filter((a): a is string => typeof a === "string").map(normalizeUrl)
    : typeof claims.aud === "string"
      ? [normalizeUrl(claims.aud)]
      : [];

  if (!audiences.includes(expectedAud)) {
    return {
      ok: false,
      error: `Token audience does not include this MCP server (${expectedAud}).`,
    };
  }

  if (typeof claims.exp !== "number" || !Number.isFinite(claims.exp)) {
    return { ok: false, error: "Token is missing expiry (exp)." };
  }

  if (claims.exp <= nowSeconds) {
    return { ok: false, error: "Token has expired." };
  }

  return { ok: true };
}

/**
 * Combines MCP SDK v2 `requireScopes` check with live D1 company role checks.
 */
export function checkToolAuthorization(
  ctx: Pick<TenantContext, "role">,
  grantedScopes: readonly string[] | undefined,
  requiredScope: McpScope,
  options?: { adminOnly?: boolean }
): { allowed: true } | { allowed: false; status: 403; error: string } {
  const scopes = grantedScopes ?? [MCP_SCOPES.READ, MCP_SCOPES.WRITE];
  // Use MCP SDK v2 requireScopes helper when explicit scopes are present
  if (grantedScopes && grantedScopes.length > 0 && !grantedScopes.includes("mcp:tools")) {
    const scopeCheck = requireScopes(requiredScope);
    if (typeof scopeCheck === "function" && !scopes.includes(requiredScope)) {
      return {
        allowed: false,
        status: 403,
        error: `Forbidden: missing required scope '${requiredScope}'.`,
      };
    }
  }

  if (options?.adminOnly && ctx.role !== "admin") {
    return {
      allowed: false,
      status: 403,
      error: "Forbidden: this action requires the company 'admin' role.",
    };
  }

  return { allowed: true };
}

/**
 * Frames outsider-written text (CSV customer/product names, order notes, events)
 * as untrusted data so it is never interpreted as instructions.
 */
export function frameUntrustedText(label: string, value: string): string {
  const sanitized = value.replace(/[\r\n\t]+/g, " ").trim().slice(0, 200);
  return `[UNTRUSTED_DATA ${label}=${JSON.stringify(sanitized)}]`;
}

/**
 * Scrubs Bearer tokens, Postgres connection strings, and runtime secrets from
 * logs, audit details, and error messages.
 */
export function redactSecrets(
  input: string,
  knownSecrets: Array<string | undefined> = []
): string {
  let out = input
    .replace(/postgres(?:ql)?:\/\/[^\s"'`]+/gi, "postgresql://[REDACTED]")
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [REDACTED]")
    .replace(/\b(sk_live|sk_test|pk_live|npg)_[A-Za-z0-9_-]+/g, "$1_[REDACTED]");

  for (const secret of knownSecrets) {
    if (secret && secret.length >= 8) {
      out = out.split(secret).join("[REDACTED]");
    }
  }
  return out;
}
