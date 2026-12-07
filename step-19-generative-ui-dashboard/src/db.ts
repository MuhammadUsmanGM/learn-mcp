import { Client } from "pg";
import { withSpan } from "./observability";
import type { TenantContext } from "./tenant";

/**
 * Tenant router: selects the shared Hyperdrive binding (DB) for shared-tier
 * companies or the dedicated enterprise Hyperdrive binding (DB_DEDICATED) for
 * dedicated-tier companies. Tool code never inspects which tier it runs on.
 */
export function resolveTenantHyperdrive(
  env: Env,
  ctx: Pick<TenantContext, "tier" | "dbBinding">
): Hyperdrive {
  if (ctx.tier === "dedicated" && ctx.dbBinding === "DB_DEDICATED") {
    if (!env.DB_DEDICATED) {
      throw new Error(
        "Dedicated Hyperdrive binding DB_DEDICATED is not configured."
      );
    }
    return env.DB_DEDICATED;
  }

  if (!env.DB) {
    throw new Error("Shared Hyperdrive binding DB is not configured.");
  }
  return env.DB;
}

/**
 * Single tenant-scoped transaction helper for all business database access.
 * Routes to shared or dedicated Hyperdrive via resolveTenantHyperdrive,
 * opens READ COMMITTED, and sets app.tenant_id transaction-locally.
 */
export async function forTenant<T>(
  env: Env,
  ctx: Pick<TenantContext, "orgId" | "tier" | "dbBinding">,
  fn: (client: Client) => Promise<T>
): Promise<T> {
  if (!ctx.orgId || ctx.orgId.trim().length === 0) {
    throw new Error("Tenant orgId is required for database access.");
  }

  const hyperdrive = resolveTenantHyperdrive(env, ctx);
  return withSpan(
    "db.forTenant",
    {
      traceId: (ctx as { requestId?: string }).requestId ?? "db-tx",
      orgId: ctx.orgId,
      attributes: { tier: ctx.tier, dbBinding: ctx.dbBinding },
    },
    async () => {
      const client = new Client({ connectionString: hyperdrive.connectionString });
      client.on("error", (err) => {
        console.error("Postgres client error:", err.message);
      });

      await client.connect();
      try {
        await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
        await client.query("SELECT set_config('app.tenant_id', $1, true)", [
          ctx.orgId,
        ]);
        const result = await fn(client);
        await client.query("COMMIT");
        return result;
      } catch (err) {
        await client.query("ROLLBACK").catch(() => {});
        throw err;
      } finally {
        await client.end().catch((err) => {
          console.error("Postgres client close error:", String(err));
        });
      }
    }
  );
}
