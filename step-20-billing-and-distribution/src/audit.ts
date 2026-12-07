import { redactSecrets } from "./security";

export interface AuditLogEntry {
  orgId: string;
  userId: string;
  toolName: string;
  status: "ok" | "denied" | "error";
  durationMs: number;
  detail?: string;
}

export async function recordAuditLog(
  db: D1Database,
  entry: AuditLogEntry,
  knownSecrets: Array<string | undefined> = []
): Promise<void> {
  const id = `aud_${crypto.randomUUID().slice(0, 12)}`;
  const safeDetail = entry.detail
    ? redactSecrets(entry.detail, knownSecrets).slice(0, 240)
    : null;

  await db
    .prepare(
      `INSERT INTO audit_logs (id, org_id, user_id, tool_name, status, duration_ms, detail, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .bind(
      id,
      entry.orgId,
      entry.userId,
      entry.toolName,
      entry.status,
      Math.max(0, Math.round(entry.durationMs)),
      safeDetail,
      new Date().toISOString()
    )
    .run();
}

export async function listAuditLogs(
  db: D1Database,
  orgId: string,
  limit = 20
): Promise<
  Array<{
    id: string;
    orgId: string;
    userId: string;
    toolName: string;
    status: string;
    durationMs: number;
    detail: string | null;
    createdAt: string;
  }>
> {
  const safeLimit = Math.min(Math.max(1, Math.floor(limit)), 50);
  const res = await db
    .prepare(
      `SELECT id, org_id, user_id, tool_name, status, duration_ms, detail, created_at
       FROM audit_logs
       WHERE org_id = ?
       ORDER BY created_at DESC
       LIMIT ?`
    )
    .bind(orgId, safeLimit)
    .all<{
      id: string;
      org_id: string;
      user_id: string;
      tool_name: string;
      status: string;
      duration_ms: number;
      detail: string | null;
      created_at: string;
    }>();

  return (res.results ?? []).map((r) => ({
    id: r.id,
    orgId: r.org_id,
    userId: r.user_id,
    toolName: r.tool_name,
    status: r.status,
    durationMs: Number(r.duration_ms),
    detail: r.detail,
    createdAt: r.created_at,
  }));
}
