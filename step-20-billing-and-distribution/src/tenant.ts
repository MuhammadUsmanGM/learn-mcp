import { type CompanyRole, normalizeRole } from "./auth";

export type TenantTier = "shared" | "dedicated";
export type TenantDbBinding = "DB" | "DB_DEDICATED";

export interface TenantContext {
  orgId: string;
  userId: string;
  role: CompanyRole;
  tier: TenantTier;
  dbBinding: TenantDbBinding;
  email: string;
  requestId: string;
}

/**
 * Reusable tenant envelope carried on every background queue message,
 * Workflow run, MCP Task, and Event in Steps 11–21.
 */
export interface TenantEnvelope {
  orgId: string;
  userId: string;
  requestId: string;
}

function assertNonEmptySegment(value: string, label: string): string {
  const trimmed = value.trim();
  if (!trimmed || trimmed.includes(":")) {
    throw new Error(`Invalid ${label} segment for tenant-scoped key.`);
  }
  return trimmed;
}

/**
 * Builds a company-scoped KV key: org:<orgId>:<part1>:<part2>...
 * Guarantees two companies can never collide on a KV entry.
 */
export function tenantKey(
  ctx: Pick<TenantContext, "orgId">,
  ...parts: string[]
): string {
  const orgId = assertNonEmptySegment(ctx.orgId, "orgId");
  if (parts.length === 0) {
    throw new Error("At least one key part is required for tenantKey.");
  }
  const cleanParts = parts.map((p, idx) =>
    assertNonEmptySegment(p, `part[${idx}]`)
  );
  return `org:${orgId}:${cleanParts.join(":")}`;
}

/**
 * Builds a company- and user-scoped Durable Object name:
 * org:<orgId>:user:<userId> (or org:<orgId>:user:<userId>:<suffix>).
 */
export function tenantObjectName(
  ctx: Pick<TenantContext, "orgId" | "userId">,
  suffix?: string
): string {
  const orgId = assertNonEmptySegment(ctx.orgId, "orgId");
  const userId = assertNonEmptySegment(ctx.userId, "userId");
  if (suffix) {
    return `org:${orgId}:user:${userId}:${assertNonEmptySegment(suffix, "suffix")}`;
  }
  return `org:${orgId}:user:${userId}`;
}

/**
 * Builds a strictly company-scoped Durable Object name (`org:<orgId>`)
 * for per-company usage metering and plan enforcement.
 */
export function tenantCompanyObjectName(
  ctx: Pick<TenantContext, "orgId">
): string {
  const orgId = assertNonEmptySegment(ctx.orgId, "orgId");
  return `org:${orgId}`;
}

/**
 * Creates a serializable tenant envelope for async background work.
 */
export function createTenantEnvelope(ctx: TenantContext): TenantEnvelope {
  return {
    orgId: ctx.orgId,
    userId: ctx.userId,
    requestId: ctx.requestId,
  };
}

/**
 * Resolves { orgId, userId, role, tier, dbBinding, email, requestId } once per request
 * from the verified token's userId & orgId by re-checking live membership and tenant
 * routing in D1. Returns null if the user has been removed from the company.
 */
export async function resolveTenantContext(
  db: D1Database,
  userId: string,
  orgId: string,
  requestId: string = crypto.randomUUID()
): Promise<TenantContext | null> {
  const row = await db
    .prepare(
      `SELECT
         m.organizationId AS orgId,
         m.role AS role,
         u.email AS email,
         COALESCE(t.tier, 'shared') AS tier,
         COALESCE(t.db_binding, 'DB') AS dbBinding
       FROM member m
       JOIN user u ON u.id = m.userId
       LEFT JOIN tenants t ON t.org_id = m.organizationId
       WHERE m.userId = ? AND m.organizationId = ?
       LIMIT 1`
    )
    .bind(userId, orgId)
    .first<{
      orgId: string;
      role: string;
      email: string;
      tier: string;
      dbBinding: string;
    }>();

  if (!row) return null;

  const tier: TenantTier = row.tier === "dedicated" ? "dedicated" : "shared";
  const dbBinding: TenantDbBinding =
    tier === "dedicated" && row.dbBinding === "DB_DEDICATED"
      ? "DB_DEDICATED"
      : "DB";

  return {
    orgId: row.orgId,
    userId,
    role: normalizeRole(row.role),
    tier,
    dbBinding,
    email: row.email,
    requestId,
  };
}

export async function listUserCompanies(
  db: D1Database,
  userId: string
): Promise<
  Array<{
    orgId: string;
    name: string;
    slug: string;
    role: CompanyRole;
    tier: TenantTier;
  }>
> {
  const res = await db
    .prepare(
      `SELECT
         o.id AS orgId,
         o.name AS name,
         o.slug AS slug,
         m.role AS role,
         COALESCE(t.tier, 'shared') AS tier
       FROM member m
       JOIN organization o ON o.id = m.organizationId
       LEFT JOIN tenants t ON t.org_id = o.id
       WHERE m.userId = ?
       ORDER BY o.name ASC`
    )
    .bind(userId)
    .all<{
      orgId: string;
      name: string;
      slug: string;
      role: string;
      tier: string;
    }>();

  return (res.results ?? []).map((r) => ({
    orgId: r.orgId,
    name: r.name,
    slug: r.slug,
    role: normalizeRole(r.role),
    tier: r.tier === "dedicated" ? "dedicated" : "shared",
  }));
}

export async function createCompanyInvitation(
  db: D1Database,
  ctx: TenantContext,
  email: string,
  role: CompanyRole
): Promise<{ invitationId: string; email: string; role: CompanyRole; expiresAt: string }> {
  const normalizedEmail = email.trim().toLowerCase();
  const invitationId = `inv_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
  const now = new Date();
  const expiresAt = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000).toISOString();

  await db
    .prepare(
      `INSERT INTO invitation (id, organizationId, email, role, status, expiresAt, createdAt, inviterId)
       VALUES (?, ?, ?, ?, 'pending', ?, ?, ?)`
    )
    .bind(
      invitationId,
      ctx.orgId,
      normalizedEmail,
      role,
      expiresAt,
      now.toISOString(),
      ctx.userId
    )
    .run();

  return {
    invitationId,
    email: normalizedEmail,
    role,
    expiresAt,
  };
}

export async function acceptCompanyInvitation(
  db: D1Database,
  user: { id: string; email: string },
  invitationId: string
): Promise<{ ok: true; orgId: string; role: CompanyRole } | { ok: false; error: string }> {
  const inv = await db
    .prepare(
      `SELECT id, organizationId, email, role, status, expiresAt
       FROM invitation
       WHERE id = ?
       LIMIT 1`
    )
    .bind(invitationId)
    .first<{
      id: string;
      organizationId: string;
      email: string;
      role: string | null;
      status: string;
      expiresAt: string;
    }>();

  if (!inv || inv.status !== "pending") {
    return { ok: false, error: "Invitation not found or already used." };
  }

  if (new Date(inv.expiresAt).getTime() < Date.now()) {
    return { ok: false, error: "Invitation has expired." };
  }

  if (inv.email.toLowerCase() !== user.email.toLowerCase()) {
    return {
      ok: false,
      error: "This invitation was issued for a different email address.",
    };
  }

  const existing = await db
    .prepare(
      "SELECT id FROM member WHERE organizationId = ? AND userId = ? LIMIT 1"
    )
    .bind(inv.organizationId, user.id)
    .first<{ id: string }>();

  const role = normalizeRole(inv.role);
  const now = new Date().toISOString();

  if (!existing) {
    const memberId = `mem_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
    await db.batch([
      db
        .prepare(
          "INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)"
        )
        .bind(memberId, inv.organizationId, user.id, role, now),
      db
        .prepare("UPDATE invitation SET status = 'accepted' WHERE id = ?")
        .bind(inv.id),
    ]);
  } else {
    await db
      .prepare("UPDATE invitation SET status = 'accepted' WHERE id = ?")
      .bind(inv.id)
      .run();
  }

  return { ok: true, orgId: inv.organizationId, role };
}

export async function removeCompanyMember(
  db: D1Database,
  ctx: TenantContext,
  targetEmail: string
): Promise<{ ok: true; removedEmail: string } | { ok: false; error: string }> {
  const normalized = targetEmail.trim().toLowerCase();
  const target = await db
    .prepare(
      `SELECT m.id AS memberId, m.userId AS userId, m.role AS role, u.email AS email
       FROM member m
       JOIN user u ON u.id = m.userId
       WHERE m.organizationId = ? AND LOWER(u.email) = ?
       LIMIT 1`
    )
    .bind(ctx.orgId, normalized)
    .first<{ memberId: string; userId: string; role: string; email: string }>();

  if (!target) {
    return {
      ok: false,
      error: `Member "${targetEmail}" was not found in your company.`,
    };
  }

  if (normalizeRole(target.role) === "admin") {
    const admins = await db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM member WHERE organizationId = ? AND LOWER(role) IN ('admin', 'owner')`
      )
      .bind(ctx.orgId)
      .first<{ cnt: number }>();

    if ((admins?.cnt ?? 0) <= 1) {
      return {
        ok: false,
        error: "Cannot remove the last admin of the company.",
      };
    }
  }

  await db
    .prepare("DELETE FROM member WHERE id = ? AND organizationId = ?")
    .bind(target.memberId, ctx.orgId)
    .run();

  return { ok: true, removedEmail: target.email };
}
