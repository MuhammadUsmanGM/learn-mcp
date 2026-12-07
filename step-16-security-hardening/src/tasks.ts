import {
  INVALID_PARAMS,
  type McpServer,
  ProtocolError,
  type Task,
  type TaskStatus,
} from "@modelcontextprotocol/server";
import { z } from "zod";
import { forTenant } from "./db";
import { type ReportStatusResult, getReportStatus } from "./reports";
import { type TenantContext, resolveTenantContext } from "./tenant";
import { markReportStatus } from "./workflows/sales-report";

export const TASK_TTL_MS = 24 * 60 * 60 * 1000;
export const TASK_POLL_INTERVAL_MS = 2000;

export const TaskIdParamsSchema = z
  .object({
    taskId: z.string().min(1),
  })
  .passthrough();

export const ListTasksParamsSchema = z
  .object({
    cursor: z.string().optional(),
  })
  .passthrough();

export const UpdateTaskParamsSchema = z
  .object({
    taskId: z.string().min(1),
    action: z.enum(["accept", "decline", "cancel"]).optional(),
    content: z.record(z.string(), z.unknown()).optional(),
  })
  .passthrough();

/**
 * Maps internal Workflow/report_runs status to standard MCP TaskStatus.
 */
export function mapRunStatusToMcpTaskStatus(runStatus: string): TaskStatus {
  switch (runStatus) {
    case "input_required":
      return "input_required";
    case "published":
      return "completed";
    case "failed":
    case "refused":
      return "failed";
    case "cancelled":
      return "cancelled";
    default:
      return "working";
  }
}

export function toMcpTask(report: ReportStatusResult): Task {
  const status = mapRunStatusToMcpTaskStatus(report.status);
  const statusMessage =
    report.refusalReason ??
    report.errorMessage ??
    report.progressMessage ??
    `Step: ${report.currentStep} (${report.progressPercent}%)`;

  return {
    taskId: report.runId,
    status,
    statusMessage,
    createdAt: report.createdAt,
    lastUpdatedAt: report.updatedAt,
    ttl: TASK_TTL_MS,
    pollInterval: TASK_POLL_INTERVAL_MS,
  };
}

export async function getTaskForTenant(
  env: Env,
  ctx: TenantContext,
  taskId: string
): Promise<{ task: Task; report: ReportStatusResult }> {
  const report = await getReportStatus(env, ctx, taskId);
  if (!report) {
    throw new ProtocolError(INVALID_PARAMS, `Task '${taskId}' not found.`);
  }
  return { task: toMcpTask(report), report };
}

export async function listTasksForTenant(
  env: Env,
  ctx: TenantContext
): Promise<Task[]> {
  const rows = await forTenant(env, ctx, async (client) => {
    const res = await client.query<{
      run_id: string;
      year: number;
      months: number;
      started_by: string;
      status: string;
      current_step: string;
      progress_percent: number;
      progress_message: string | null;
      error_message: string | null;
      refusal_reason: string | null;
      approved_by: string | null;
      created_at: string | Date;
      updated_at: string | Date;
      published_at: string | Date | null;
    }>(
      `SELECT run_id, year, months, started_by, status, current_step,
              progress_percent, progress_message, error_message,
              refusal_reason, approved_by, created_at, updated_at, published_at
       FROM public.report_runs
       WHERE org_id = $1
       ORDER BY created_at DESC
       LIMIT 25`,
      [ctx.orgId]
    );
    return res.rows;
  });

  return rows.map((r) =>
    toMcpTask({
      runId: r.run_id,
      year: Number(r.year),
      months: Number(r.months ?? 12),
      startedBy: r.started_by,
      status: r.status,
      currentStep: r.current_step,
      progressPercent: Number(r.progress_percent ?? 0),
      progressMessage: r.progress_message,
      inputRequiredPayload: null,
      workflowStatus: null,
      errorMessage: r.error_message,
      refusalReason: r.refusal_reason,
      approvedBy: r.approved_by,
      createdAt:
        r.created_at instanceof Date
          ? r.created_at.toISOString()
          : String(r.created_at),
      updatedAt:
        r.updated_at instanceof Date
          ? r.updated_at.toISOString()
          : String(r.updated_at),
      publishedAt:
        r.published_at instanceof Date
          ? r.published_at.toISOString()
          : r.published_at,
      summary: null,
    })
  );
}

export async function cancelTaskForTenant(
  env: Env,
  ctx: TenantContext,
  taskId: string,
  reason = "Task cancelled by caller."
): Promise<Task> {
  const { report } = await getTaskForTenant(env, ctx, taskId);

  if (env.SALES_REPORT_WORKFLOW) {
    try {
      const instance = await env.SALES_REPORT_WORKFLOW.get(taskId);
      await instance.terminate();
    } catch {
      // Instance may already be terminated or completed; DB status still updates.
    }
  }

  await markReportStatus(env, ctx, taskId, "cancelled", reason);
  const updated = await getReportStatus(env, ctx, taskId);
  return toMcpTask(updated ?? { ...report, status: "cancelled", refusalReason: reason });
}

export async function updateTaskForTenant(
  env: Env,
  ctx: TenantContext,
  taskId: string,
  params: { action?: "accept" | "decline" | "cancel"; content?: Record<string, unknown> }
): Promise<Task> {
  const { report } = await getTaskForTenant(env, ctx, taskId);

  if (report.startedBy !== ctx.userId) {
    throw new ProtocolError(
      INVALID_PARAMS,
      "Only the user who started this task can answer its input_required prompt."
    );
  }

  // Authority at run time: if user was removed from the company while waiting
  // in input_required, cancel the task instead of continuing.
  const liveMember = await resolveTenantContext(
    env.AUTH_DB,
    ctx.userId,
    ctx.orgId,
    ctx.requestId
  );

  if (!liveMember) {
    return cancelTaskForTenant(
      env,
      ctx,
      taskId,
      "Task cancelled: user is no longer a member of this company."
    );
  }

  const confirmed =
    params.action !== "decline" &&
    params.action !== "cancel" &&
    params.content?.confirmLargeReport !== false;

  if (!confirmed) {
    if (env.SALES_REPORT_WORKFLOW) {
      try {
        const instance = await env.SALES_REPORT_WORKFLOW.get(taskId);
        await instance.sendEvent({
          type: "large-report-confirm",
          payload: {
            userId: ctx.userId,
            orgId: ctx.orgId,
            confirm: false,
            respondedAt: new Date().toISOString(),
          },
        });
      } catch {
        // Fall through to cancel
      }
    }
    return cancelTaskForTenant(env, ctx, taskId, "Task cancelled by user during confirmation.");
  }

  if (env.SALES_REPORT_WORKFLOW) {
    const instance = await env.SALES_REPORT_WORKFLOW.get(taskId);
    await instance.sendEvent({
      type: "large-report-confirm",
      payload: {
        userId: ctx.userId,
        orgId: ctx.orgId,
        confirm: true,
        respondedAt: new Date().toISOString(),
      },
    });
  }

  return {
    ...toMcpTask(report),
    status: "working",
    statusMessage: "Confirmation received; resuming durable sales report.",
    lastUpdatedAt: new Date().toISOString(),
  };
}

/**
 * Registers the standard MCP Tasks capability and request handlers (`tasks/get`,
 * `tasks/result`, `tasks/list`, `tasks/cancel`, `tasks/update`) on the server.
 */
export function registerMcpTasksHandlers(
  server: McpServer,
  env: Env,
  ctx: TenantContext
): void {
  server.server.registerCapabilities({
    tasks: {
      list: {},
      cancel: {},
      requests: {
        tools: {
          call: {},
        },
      },
    },
  });

  server.server.setRequestHandler(
    "tasks/get",
    { params: TaskIdParamsSchema },
    async (params) => {
      const { task, report } = await getTaskForTenant(
        env,
        ctx,
        params.taskId
      );
      if (task.status === "input_required" && report.inputRequiredPayload) {
        return {
          ...task,
          _meta: {
            "io.modelcontextprotocol/inputRequired": report.inputRequiredPayload,
          },
        };
      }
      return task;
    }
  );

  server.server.setRequestHandler(
    "tasks/result",
    { params: TaskIdParamsSchema },
    async (params) => {
      const { task, report } = await getTaskForTenant(
        env,
        ctx,
        params.taskId
      );

      if (task.status === "working" || task.status === "input_required") {
        throw new ProtocolError(
          INVALID_PARAMS,
          `Task '${task.taskId}' is still ${task.status} (${report.progressPercent}%).`
        );
      }

      if (task.status === "failed" || task.status === "cancelled") {
        return {
          isError: true,
          content: [
            {
              type: "text" as const,
              text: `Report task ${report.runId} ${task.status}: ${
                report.refusalReason ?? report.errorMessage ?? "Did not complete."
              }`,
            },
          ],
        };
      }

      return {
        content: [
          {
            type: "text" as const,
            text: [
              `Sales report ${report.runId} (${report.year}, ${report.months} months): ${report.status}`,
              `- Total orders: ${report.summary?.totalOrders ?? 0}`,
              `- Total revenue: PKR ${(report.summary?.totalRevenuePkr ?? 0).toLocaleString("en-US")}`,
            ].join("\n"),
          },
        ],
        structuredContent: {
          runId: report.runId,
          year: report.year,
          months: report.months,
          status: report.status,
          progressPercent: report.progressPercent,
          summary: report.summary,
        },
      };
    }
  );

  server.server.setRequestHandler(
    "tasks/list",
    { params: ListTasksParamsSchema },
    async () => {
      const tasks = await listTasksForTenant(env, ctx);
      return { tasks };
    }
  );

  server.server.setRequestHandler(
    "tasks/cancel",
    { params: TaskIdParamsSchema },
    async (params) => {
      return cancelTaskForTenant(env, ctx, params.taskId);
    }
  );

  server.server.setRequestHandler(
    "tasks/update",
    { params: UpdateTaskParamsSchema },
    async (params) => {
      return updateTaskForTenant(env, ctx, params.taskId, {
        action: params.action,
        content: params.content,
      });
    }
  );
}
