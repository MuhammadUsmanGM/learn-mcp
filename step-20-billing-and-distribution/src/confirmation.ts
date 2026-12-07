import { createRequestStateCodec } from "@modelcontextprotocol/server";
import type { TenantContext } from "./tenant";

export interface SealedConfirmationPayload {
  orgId: string;
  userId: string;
  toolName: string;
  argsHash: string;
  confirmationWord: string;
  issuedAt: number;
}

const CONFIRMATION_TTL_SECONDS = 300;

export async function hashToolArgs(args: Record<string, unknown>): Promise<string> {
  const canonical = JSON.stringify(
    Object.keys(args)
      .sort()
      .reduce<Record<string, unknown>>((acc, k) => {
        if (k !== "confirmationToken" && k !== "confirmationText") {
          acc[k] = args[k];
        }
        return acc;
      }, {})
  );
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(canonical)
  );
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function getSigningKey(env: Env): string {
  const key = env.REQUEST_STATE_SECRET || env.BETTER_AUTH_SECRET;
  if (!key || key.length < 32) {
    throw new Error(
      "REQUEST_STATE_SECRET (or BETTER_AUTH_SECRET >= 32 bytes) is required."
    );
  }
  return key;
}

function makeBindingString(
  orgId: string,
  userId: string,
  toolName: string,
  argsHash: string
): string {
  return `${orgId}\0${userId}\0${toolName}\0${argsHash}`;
}

/**
 * Mints an HMAC-sealed confirmationToken / requestState bound to
 * { orgId, userId, toolName, argsHash } with a 5-minute TTL using MCP SDK v2's
 * createRequestStateCodec.
 */
export async function mintSealedConfirmation(
  env: Env,
  ctx: Pick<TenantContext, "orgId" | "userId">,
  toolName: string,
  args: Record<string, unknown>,
  confirmationWord: string
): Promise<{ confirmationToken: string; argsHash: string; expiresInSeconds: number }> {
  const argsHash = await hashToolArgs(args);
  const binding = makeBindingString(ctx.orgId, ctx.userId, toolName, argsHash);
  const codec = createRequestStateCodec<SealedConfirmationPayload>({
    key: getSigningKey(env),
    ttlSeconds: CONFIRMATION_TTL_SECONDS,
    bind: () => binding,
  });

  const payload: SealedConfirmationPayload = {
    orgId: ctx.orgId,
    userId: ctx.userId,
    toolName,
    argsHash,
    confirmationWord,
    issuedAt: Math.floor(Date.now() / 1000),
  };

  const confirmationToken = await codec.mint(payload, {} as never);
  return {
    confirmationToken,
    argsHash,
    expiresInSeconds: CONFIRMATION_TTL_SECONDS,
  };
}

/**
 * Verifies a sealed confirmationToken / requestState against the caller's
 * company, user, tool name, exact arguments, and expiry.
 */
export async function verifySealedConfirmation(
  env: Env,
  ctx: Pick<TenantContext, "orgId" | "userId">,
  toolName: string,
  args: Record<string, unknown>,
  confirmationToken: string
): Promise<
  | { ok: true; payload: SealedConfirmationPayload }
  | { ok: false; error: string }
> {
  if (!confirmationToken || confirmationToken.trim().length === 0) {
    return { ok: false, error: "Missing sealed confirmation token." };
  }

  try {
    const argsHash = await hashToolArgs(args);
    const binding = makeBindingString(ctx.orgId, ctx.userId, toolName, argsHash);
    const codec = createRequestStateCodec<SealedConfirmationPayload>({
      key: getSigningKey(env),
      ttlSeconds: CONFIRMATION_TTL_SECONDS,
      bind: () => binding,
    });

    const payload = await codec.verify(confirmationToken, {} as never);
    if (
      payload.orgId !== ctx.orgId ||
      payload.userId !== ctx.userId ||
      payload.toolName !== toolName ||
      payload.argsHash !== argsHash
    ) {
      return {
        ok: false,
        error: "Confirmation token does not match the caller, company, or arguments.",
      };
    }

    return { ok: true, payload };
  } catch {
    return {
      ok: false,
      error:
        "Invalid, expired, tampered, or cross-tenant confirmation token. Request a fresh confirmation.",
    };
  }
}
