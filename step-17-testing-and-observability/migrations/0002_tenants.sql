CREATE TABLE IF NOT EXISTS "tenants" (
  "org_id" TEXT PRIMARY KEY NOT NULL,
  "tier" TEXT NOT NULL DEFAULT 'shared' CHECK ("tier" IN ('shared', 'dedicated')),
  "db_binding" TEXT NOT NULL DEFAULT 'DB' CHECK ("db_binding" IN ('DB', 'DB_DEDICATED')),
  "created_at" TEXT NOT NULL
);
