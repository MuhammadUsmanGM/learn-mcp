import fs from "node:fs";
import path from "node:path";
import { neon } from "@neondatabase/serverless";
import { Client as PgClient } from "pg";

export interface ScriptDbClient {
  query<T = Record<string, unknown>>(
    text: string,
    values?: unknown[]
  ): Promise<{ rows: T[] }>;
  end(): Promise<void>;
}

export function loadDevVars(): void {
  const devVarsPath = path.join(import.meta.dirname, "..", ".dev.vars");
  if (!fs.existsSync(devVarsPath)) return;
  const content = fs.readFileSync(devVarsPath, "utf8");
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    const val = trimmed.slice(eq + 1).trim().replace(/^["']|["']$/g, "");
    if (key && val && process.env[key] === undefined) {
      process.env[key] = val;
    }
  }
}

export function loadDatabaseUrl(): string {
  if (process.env.DATABASE_URL) {
    return process.env.DATABASE_URL;
  }
  const devVarsPath = path.join(import.meta.dirname, "..", ".dev.vars");
  if (fs.existsSync(devVarsPath)) {
    const content = fs.readFileSync(devVarsPath, "utf8");
    for (const line of content.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const eq = trimmed.indexOf("=");
      if (eq === -1) continue;
      const key = trimmed.slice(0, eq).trim();
      const val = trimmed.slice(eq + 1).trim().replace(/^["']|["']$/g, "");
      if (key === "DATABASE_URL" && val) {
        return val;
      }
    }
  }
  throw new Error(
    "DATABASE_URL is required. Set it in your environment or in step-05-relational-databases/.dev.vars."
  );
}

/**
 * Splits a multi-statement SQL migration file into individual statements
 * while respecting single-quoted string literals and `--` line comments.
 */
function splitSqlStatements(sql: string): string[] {
  const statements: string[] = [];
  let current = "";
  let inSingleQuote = false;
  let inLineComment = false;

  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i];
    const next = sql[i + 1];

    if (inLineComment) {
      if (ch === "\n") {
        inLineComment = false;
        current += ch;
      }
      continue;
    }

    if (!inSingleQuote && ch === "-" && next === "-") {
      inLineComment = true;
      i++;
      continue;
    }

    if (ch === "'") {
      if (inSingleQuote && next === "'") {
        current += "''";
        i++;
        continue;
      }
      inSingleQuote = !inSingleQuote;
      current += ch;
      continue;
    }

    if (!inSingleQuote && ch === ";") {
      const trimmed = current.trim();
      if (trimmed.length > 0) {
        statements.push(trimmed);
      }
      current = "";
      continue;
    }

    current += ch;
  }

  const tail = current.trim();
  if (tail.length > 0) {
    statements.push(tail);
  }
  return statements;
}

/**
 * Connects over plain HTTPS fetch() via @neondatabase/serverless when targeting
 * Neon (*.neon.tech) so networks blocking TCP 5432 or WebSockets still work,
 * and uses standard node-postgres (pg) for local or non-Neon Postgres.
 */
export async function connectScriptClient(
  connectionString: string
): Promise<ScriptDbClient> {
  const host = new URL(connectionString).hostname.toLowerCase();
  const isNeon = host.endsWith(".neon.tech");

  if (isNeon) {
    const sql = neon(connectionString);
    return {
      async query<T = Record<string, unknown>>(
        text: string,
        values?: unknown[]
      ): Promise<{ rows: T[] }> {
        const trimmed = text.trim().toUpperCase();
        // Neon HTTP transport runs each statement over stateless HTTP; BEGIN/COMMIT/ROLLBACK are no-ops here.
        if (
          trimmed === "BEGIN" ||
          trimmed === "COMMIT" ||
          trimmed === "ROLLBACK"
        ) {
          return { rows: [] };
        }

        if (values && values.length > 0) {
          const rows = (await sql.query(text, values)) as T[];
          return { rows };
        }

        const stmts = splitSqlStatements(text);
        let lastRows: T[] = [];
        for (const stmt of stmts) {
          lastRows = (await sql.query(stmt)) as T[];
        }
        return { rows: lastRows };
      },
      async end(): Promise<void> {
        // Stateless HTTP client — nothing to close.
      },
    };
  }

  const client = new PgClient({ connectionString });
  client.on("error", (err) => {
    console.error("Postgres client error:", err.message);
  });
  await client.connect();
  return client as unknown as ScriptDbClient;
}
