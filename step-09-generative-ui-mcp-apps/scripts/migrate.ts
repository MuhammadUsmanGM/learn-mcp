import fs from "node:fs";
import path from "node:path";
import { connectScriptClient, loadDatabaseUrl } from "./pg-connect";

async function main() {
  const client = await connectScriptClient(loadDatabaseUrl());
  try {
    await client.query(`
      CREATE TABLE IF NOT EXISTS public.schema_migrations (
        name TEXT PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    const appliedResult = await client.query<{ name: string }>(
      "SELECT name FROM public.schema_migrations"
    );
    const applied = new Set(appliedResult.rows.map((r) => r.name));

    const migrationsDir = path.join(
      import.meta.dirname,
      "..",
      "db",
      "migrations"
    );
    const files = fs
      .readdirSync(migrationsDir)
      .filter((f) => f.endsWith(".sql"))
      .sort();

    for (const file of files) {
      if (applied.has(file)) {
        console.log(`skip  ${file} (already applied)`);
        continue;
      }

      const sql = fs.readFileSync(path.join(migrationsDir, file), "utf8");
      await client.query("BEGIN");
      try {
        await client.query(sql);
        await client.query(
          "INSERT INTO public.schema_migrations (name) VALUES ($1)",
          [file]
        );
        await client.query("COMMIT");
        console.log(`apply ${file} OK`);
      } catch (err) {
        await client.query("ROLLBACK");
        throw err;
      }
    }
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  console.error("Migration failed:", err);
  process.exit(1);
});
