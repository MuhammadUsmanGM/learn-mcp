import { redactSecrets } from "./security";

export interface ToolCallLog {
  event: "mcp.tool.call";
  tool: string;
  orgId: string;
  userId: string;
  requestId: string;
  durationMs: number;
  status: "ok" | "denied" | "error";
  errorType?: string;
}

export interface SpanLog {
  event: "mcp.span";
  span: string;
  traceId: string;
  orgId?: string;
  durationMs: number;
  status: "ok" | "error";
  errorType?: string;
  attributes?: Record<string, string | number | boolean>;
}

/**
 * Emits a structured JSON log line for an MCP tool call without secrets or PII.
 */
export function logToolCall(entry: Omit<ToolCallLog, "event">): ToolCallLog {
  const record: ToolCallLog = {
    event: "mcp.tool.call",
    ...entry,
    durationMs: Math.max(0, Math.round(entry.durationMs)),
    ...(entry.errorType
      ? { errorType: redactSecrets(entry.errorType).slice(0, 120) }
      : {}),
  };
  console.log(JSON.stringify(record));
  return record;
}

/**
 * Wraps a DB, Queue, or Workflow operation in a timed structured span.
 */
export async function withSpan<T>(
  spanName: string,
  meta: {
    traceId: string;
    orgId?: string;
    attributes?: Record<string, string | number | boolean>;
  },
  fn: () => Promise<T>
): Promise<T> {
  const start = Date.now();
  try {
    const result = await fn();
    const record: SpanLog = {
      event: "mcp.span",
      span: spanName,
      traceId: meta.traceId,
      ...(meta.orgId ? { orgId: meta.orgId } : {}),
      durationMs: Math.max(0, Date.now() - start),
      status: "ok",
      ...(meta.attributes ? { attributes: meta.attributes } : {}),
    };
    console.log(JSON.stringify(record));
    return result;
  } catch (err) {
    const errorType =
      err instanceof Error ? err.name : typeof err === "string" ? "Error" : "UnknownError";
    const record: SpanLog = {
      event: "mcp.span",
      span: spanName,
      traceId: meta.traceId,
      ...(meta.orgId ? { orgId: meta.orgId } : {}),
      durationMs: Math.max(0, Date.now() - start),
      status: "error",
      errorType,
      ...(meta.attributes ? { attributes: meta.attributes } : {}),
    };
    console.error(JSON.stringify(record));
    throw err;
  }
}
