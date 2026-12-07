import fs from "node:fs";
import path from "node:path";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig(async () => {
  process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_DB ??=
    "postgresql://postgres:postgres@127.0.0.1:5432/postgres";
  process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_DB_DEDICATED ??=
    "postgresql://postgres:postgres@127.0.0.1:5433/postgres";

  const migrationsPath = path.join(import.meta.dirname, "migrations");
  const migrations = await readD1Migrations(migrationsPath);

  const rlsSql = [
    fs.readFileSync(
      path.join(
        import.meta.dirname,
        "db",
        "migrations",
        "005_rls_and_connector_role.sql"
      ),
      "utf8"
    ),
    fs.readFileSync(
      path.join(
        import.meta.dirname,
        "db",
        "migrations",
        "006_company_settings.sql"
      ),
      "utf8"
    ),
    fs.readFileSync(
      path.join(
        import.meta.dirname,
        "db",
        "migrations",
        "007_pgvector_policies.sql"
      ),
      "utf8"
    ),
    fs.readFileSync(
      path.join(
        import.meta.dirname,
        "db",
        "migrations",
        "008_company_playbooks.sql"
      ),
      "utf8"
    ),
    fs.readFileSync(
      path.join(
        import.meta.dirname,
        "db",
        "migrations",
        "009_imports_queue.sql"
      ),
      "utf8"
    ),
    fs.readFileSync(
      path.join(
        import.meta.dirname,
        "db",
        "migrations",
        "010_sales_reports.sql"
      ),
      "utf8"
    ),
    fs.readFileSync(
      path.join(
        import.meta.dirname,
        "db",
        "migrations",
        "011_tasks_progress.sql"
      ),
      "utf8"
    ),
    fs.readFileSync(
      path.join(
        import.meta.dirname,
        "db",
        "migrations",
        "012_events_outbox.sql"
      ),
      "utf8"
    ),
  ].join("\n\n");

  const playbookSource = fs.readFileSync(
    path.join(import.meta.dirname, "src", "playbook.ts"),
    "utf8"
  );
  const userStateClientSource = fs.readFileSync(
    path.join(import.meta.dirname, "src", "user-state-client.ts"),
    "utf8"
  );
  const importsSource = fs.readFileSync(
    path.join(import.meta.dirname, "src", "imports.ts"),
    "utf8"
  );
  const workflowSource = fs.readFileSync(
    path.join(import.meta.dirname, "src", "workflows", "sales-report.ts"),
    "utf8"
  );
  const reportsSource = fs.readFileSync(
    path.join(import.meta.dirname, "src", "reports.ts"),
    "utf8"
  );
  const tasksSource = fs.readFileSync(
    path.join(import.meta.dirname, "src", "tasks.ts"),
    "utf8"
  );
  const eventsSource = fs.readFileSync(
    path.join(import.meta.dirname, "src", "events.ts"),
    "utf8"
  );

  const retrievalSource = fs.readFileSync(
    path.join(import.meta.dirname, "src", "retrieval.ts"),
    "utf8"
  );

  const orderQueriesSource = fs.readFileSync(
    path.join(import.meta.dirname, "src", "order-queries.ts"),
    "utf8"
  );
  const salesQueriesSource = fs.readFileSync(
    path.join(import.meta.dirname, "src", "sales-queries.ts"),
    "utf8"
  );
  const companySettingsSource = fs.readFileSync(
    path.join(import.meta.dirname, "src", "company-settings.ts"),
    "utf8"
  );
  const dbSource = fs.readFileSync(
    path.join(import.meta.dirname, "src", "db.ts"),
    "utf8"
  );
  const serverSource = fs.readFileSync(
    path.join(import.meta.dirname, "src", "server.ts"),
    "utf8"
  );

  return {
    test: {
      testTimeout: 15000,
    },
    plugins: [
      cloudflareTest({
        wrangler: { configPath: "./wrangler.jsonc" },
        remoteBindings: false,
        miniflare: {
          hyperdrives: {
            DB:
              process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_DB ??
              "postgresql://postgres:postgres@127.0.0.1:5432/postgres",
            DB_DEDICATED:
              process.env
                .CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_DB_DEDICATED ??
              "postgresql://postgres:postgres@127.0.0.1:5433/postgres",
          },
          bindings: {
            BETTER_AUTH_SECRET: "test-secret-0123456789abcdef0123456789abcdef",
            BETTER_AUTH_URL: "http://localhost:8787",
            EMBEDDER_MODE: "deterministic",
            TEST_MIGRATIONS: migrations,
            TEST_RLS_SQL: rlsSql,
            TEST_ORDER_QUERIES_SRC: orderQueriesSource,
            TEST_SALES_QUERIES_SRC: salesQueriesSource,
            TEST_COMPANY_SETTINGS_SRC: companySettingsSource,
            TEST_RETRIEVAL_SRC: retrievalSource,
            TEST_PLAYBOOK_SRC: playbookSource,
            TEST_USER_STATE_CLIENT_SRC: userStateClientSource,
            TEST_IMPORTS_SRC: importsSource,
            TEST_WORKFLOW_SRC: workflowSource,
            TEST_REPORTS_SRC: reportsSource,
            TEST_TASKS_SRC: tasksSource,
            TEST_EVENTS_SRC: eventsSource,
            TEST_DB_SRC: dbSource,
            TEST_SERVER_SRC: serverSource,
          },
        },
      }),
    ],
  };
});
