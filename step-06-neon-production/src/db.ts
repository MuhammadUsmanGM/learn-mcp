import { Client } from "pg";

/**
 * Single tenant-scoped transaction helper for all business database access.
 * - Connects through Cloudflare Hyperdrive (env.DB.connectionString), never a raw Worker secret.
 * - Opens an explicit READ COMMITTED transaction.
 * - Sets app.tenant_id transaction-locally with set_config(..., true) so pooled connections
 *   never leak one company's tenant context to the next request.
 * - Commits on success, rolls back on failure, and always closes the client.
 */
export async function forTenant<T>(
  env: Env,
  orgId: string,
  fn: (client: Client) => Promise<T>
): Promise<T> {
  if (!orgId || orgId.trim().length === 0) {
    throw new Error("Tenant orgId is required for database access.");
  }

  const connectionString = env.DB?.connectionString;
  if (!connectionString) {
    throw new Error(
      "Hyperdrive binding DB is not configured. Check wrangler.jsonc and local Hyperdrive settings."
    );
  }

  const client = new Client({ connectionString });
  client.on("error", (err) => {
    console.error("Postgres client error:", err.message);
  });

  await client.connect();
  try {
    await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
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
