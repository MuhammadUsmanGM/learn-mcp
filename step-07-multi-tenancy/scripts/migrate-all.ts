import fs from "node:fs";
import path from "node:path";
import { connectScriptClient } from "./pg-connect";

function loadEnvMap(): Record<string, string> {
  const vars: Record<string, string> = {};
  const devVarsPath = path.join(import.meta.dirname, "..", ".dev.vars");
  if (fs.existsSync(devVarsPath)) {
    const content = fs.readFileSync(devVarsPath, "utf8");
    for (const line of content.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const eq = trimmed.indexOf("=");
      if (eq === -1) continue;
      vars[trimmed.slice(0, eq).trim()] = trimmed
        .slice(eq + 1)
        .trim()
        .replace(/^["']|["']$/g, "");
    }
  }
  return { ...vars, ...(process.env as Record<string, string>) };
}

async function migrateTarget(label: string, connectionString: string) {
  console.log(`\n=== Migrating ${label} ===`);
  const client = await connectScriptClient(connectionString);
  try {
    await client.query(`
      CREATE TABLE IF NOT EXISTS public.schema_migrations (
        name TEXT PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    const applied = new Set(
      (
        await client.query<{ name: string }>(
          "SELECT name FROM public.schema_migrations"
        )
      ).rows.map((r) => r.name)
    );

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
        console.log(`  skip  ${file}`);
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
        console.log(`  apply ${file} OK`);
      } catch (err) {
        await client.query("ROLLBACK");
        throw err;
      }
    }
  } finally {
    await client.end();
  }
}

async function main() {
  const vars = loadEnvMap();
  const targets: Array<{ label: string; url: string }> = [];

  if (vars.DATABASE_URL) {
    targets.push({ label: "shared (DATABASE_URL)", url: vars.DATABASE_URL });
  }
  if (vars.DEDICATED_DATABASE_URL) {
    targets.push({
      label: "dedicated enterprise (DEDICATED_DATABASE_URL)",
      url: vars.DEDICATED_DATABASE_URL,
    });
  }

  if (targets.length === 0) {
    throw new Error(
      "Set DATABASE_URL (and optionally DEDICATED_DATABASE_URL) in environment or .dev.vars."
    );
  }

  for (const target of targets) {
    await migrateTarget(target.label, target.url);
  }
}

main().catch((err) => {
  console.error("migrate-all failed:", err);
  process.exit(1);
});
