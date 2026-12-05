import { Client } from "pg";

/**
 * Opens a short-lived node-postgres Client for a single Worker request,
 * attaches an error listener so dropped connections never crash the isolate,
 * and always closes the connection in finally.
 */
export async function withPgClient<T>(
  connectionString: string,
  fn: (client: Client) => Promise<T>
): Promise<T> {
  if (!connectionString || connectionString.trim().length === 0) {
    throw new Error(
      "DATABASE_URL is not configured. Set it via wrangler secret put DATABASE_URL or .dev.vars."
    );
  }

  const client = new Client({ connectionString });
  client.on("error", (err) => {
    console.error("Postgres client error:", err.message);
  });

  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end().catch((err) => {
      console.error("Postgres client close error:", String(err));
    });
  }
}
