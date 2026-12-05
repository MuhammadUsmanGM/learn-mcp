import path from "node:path";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig(async () => {
  const migrationsPath = path.join(import.meta.dirname, "migrations");
  const migrations = await readD1Migrations(migrationsPath);

  return {
    test: {
      testTimeout: 15000,
    },
    plugins: [
      cloudflareTest({
        wrangler: { configPath: "./wrangler.jsonc" },
        miniflare: {
          bindings: {
            BETTER_AUTH_SECRET: "test-secret-0123456789abcdef0123456789abcdef",
            BETTER_AUTH_URL: "http://localhost:8787",
            DATABASE_URL:
              process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL ?? "",
            TEST_MIGRATIONS: migrations,
          },
        },
      }),
    ],
  };
});
