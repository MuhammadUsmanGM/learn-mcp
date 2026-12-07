import { type TenantContext, tenantObjectName } from "./tenant";
import type { RateLimitResult, UserState } from "./user-state";

/**
 * Returns the signed-in user's own UserState object. The name always comes from
 * the verified company and user IDs on the TenantContext (org:<orgId>:user:<userId>),
 * never from tool input, so one user can never reach another user's draft.
 */
export function getUserState(
  env: Env,
  ctx: Pick<TenantContext, "orgId" | "userId">
): DurableObjectStub<UserState> {
  const id = env.USER_STATE.idFromName(tenantObjectName(ctx));
  return env.USER_STATE.get(id);
}

/**
 * Runs at the start of every write tool. Returns an MCP error result the model
 * can act on when the limit is exceeded, or null when the call may continue.
 */
export async function enforceWriteLimit(
  env: Env,
  ctx: Pick<TenantContext, "orgId" | "userId">,
  toolName: string
): Promise<{
  isError: true;
  content: Array<{ type: "text"; text: string }>;
  structuredContent: Record<string, unknown>;
} | null> {
  const result: RateLimitResult = await getUserState(env, ctx).checkRateLimit();
  if (result.allowed) return null;

  return {
    isError: true,
    content: [
      {
        type: "text",
        text: `RATE_LIMITED: You have reached the limit of ${result.limit} write calls per minute, so ${toolName} was not run. Wait ${result.retryAfterSeconds} second(s) and then try again. Retrying sooner will not work.`,
      },
    ],
    structuredContent: {
      error: "RATE_LIMITED",
      limit: result.limit,
      retryAfterSeconds: result.retryAfterSeconds,
    },
  };
}
