import { LATEST_PROTOCOL_VERSION } from "@modelcontextprotocol/server";
import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

interface ToolInfo {
  name: string;
  description?: string;
  annotations?: {
    readOnlyHint?: boolean;
    destructiveHint?: boolean;
    idempotentHint?: boolean;
    openWorldHint?: boolean;
  };
}

interface JsonRpcResponse {
  jsonrpc: string;
  id: number | string;
  result?: {
    tools?: ToolInfo[];
    content?: Array<{ type: string; text?: string }>;
    structuredContent?: Record<string, unknown>;
    isError?: boolean;
  };
  error?: {
    code: number;
    message: string;
  };
}

async function callMcp(
  body: Record<string, unknown>
): Promise<{ status: number; payload: JsonRpcResponse }> {
  const response = await exports.default.fetch("http://localhost/mcp", {
    method: "POST",
    headers: {
      Host: "localhost",
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": LATEST_PROTOCOL_VERSION,
    },
    body: JSON.stringify(body),
  });

  const contentType = response.headers.get("content-type") ?? "";
  let payload: JsonRpcResponse;

  if (contentType.includes("text/event-stream")) {
    const raw = await response.text();
    const dataLine = raw
      .split("\n")
      .find((line) => line.startsWith("data:"));
    if (!dataLine) {
      throw new Error(`No data line found in SSE response: ${raw}`);
    }
    payload = JSON.parse(dataLine.slice("data:".length).trim()) as JsonRpcResponse;
  } else {
    payload = (await response.json()) as JsonRpcResponse;
  }

  return { status: response.status, payload };
}

describe("learn-mcp-step-02", () => {
  it("returns health metadata on GET / and 404 on unknown routes", async () => {
    const health = await exports.default.fetch("http://localhost/");
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({
      ok: true,
      server: "learn-mcp-step-02",
      mcpEndpoint: "/mcp",
    });

    const missing = await exports.default.fetch("http://localhost/unknown");
    expect(missing.status).toBe(404);
  });

  it("exposes the four notes tools with accurate annotations and excludes bad examples", async () => {
    const { status, payload } = await callMcp({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/list",
      params: {},
    });

    expect(status).toBe(200);
    const tools = payload.result?.tools ?? [];
    const byName = new Map(tools.map((t) => [t.name, t]));

    expect([...byName.keys()].sort()).toEqual([
      "create_note",
      "delete_note",
      "get_note",
      "list_notes",
    ]);
    expect(byName.has("do_note")).toBe(false);

    expect(byName.get("list_notes")?.annotations?.readOnlyHint).toBe(true);
    expect(byName.get("list_notes")?.annotations?.destructiveHint).toBe(false);

    expect(byName.get("get_note")?.annotations?.readOnlyHint).toBe(true);
    expect(byName.get("get_note")?.annotations?.destructiveHint).toBe(false);

    expect(byName.get("create_note")?.annotations?.readOnlyHint).toBe(false);
    expect(byName.get("create_note")?.annotations?.destructiveHint).toBe(false);

    expect(byName.get("delete_note")?.annotations?.readOnlyHint).toBe(false);
    expect(byName.get("delete_note")?.annotations?.destructiveHint).toBe(true);
  });

  it("persists notes in KV across create, list, get, and delete with structuredContent", async () => {
    const created = await callMcp({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: {
        name: "create_note",
        arguments: {
          account: "Karachi Foods",
          title: "Friday price list",
          body: "Called Ali at Karachi Foods; wants updated wholesale price list on Friday.",
          tag: "pricing",
        },
      },
    });

    expect(created.status).toBe(200);
    expect(created.payload.result?.isError).not.toBe(true);
    const createdNote = (
      created.payload.result?.structuredContent as {
        note: { id: string; account: string; tag: string };
      }
    ).note;
    expect(createdNote.id).toMatch(/^note_/);
    expect(createdNote.account).toBe("Karachi Foods");
    expect(createdNote.tag).toBe("pricing");

    const listed = await callMcp({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: {
        name: "list_notes",
        arguments: { tag: "pricing", account: "karachi" },
      },
    });
    expect(listed.status).toBe(200);
    const listedData = listed.payload.result?.structuredContent as {
      notes: Array<{ id: string; preview: string }>;
      count: number;
    };
    expect(listedData.count).toBeGreaterThanOrEqual(1);
    expect(listedData.notes.some((n) => n.id === createdNote.id)).toBe(true);

    const fetched = await callMcp({
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: {
        name: "get_note",
        arguments: { id: createdNote.id },
      },
    });
    expect(fetched.status).toBe(200);
    expect(fetched.payload.result?.isError).not.toBe(true);
    expect(fetched.payload.result?.content?.[0]?.text).toContain(
      "BEGIN USER NOTE DATA"
    );
    expect(fetched.payload.result?.content?.[0]?.text).toContain(
      "updated wholesale price list"
    );

    const deleted = await callMcp({
      jsonrpc: "2.0",
      id: 5,
      method: "tools/call",
      params: {
        name: "delete_note",
        arguments: { id: createdNote.id },
      },
    });
    expect(deleted.status).toBe(200);
    expect(deleted.payload.result?.isError).not.toBe(true);
    expect(deleted.payload.result?.structuredContent).toEqual({
      deleted: true,
      id: createdNote.id,
      title: "Friday price list",
    });

    const afterDelete = await callMcp({
      jsonrpc: "2.0",
      id: 6,
      method: "tools/call",
      params: {
        name: "get_note",
        arguments: { id: createdNote.id },
      },
    });
    expect(afterDelete.status).toBe(200);
    expect(afterDelete.payload.result?.isError).toBe(true);
    expect(afterDelete.payload.result?.content?.[0]?.text).toContain("list_notes");
  });

  it("returns recoverable errors for missing notes and rejects invalid tags", async () => {
    const missingDelete = await callMcp({
      jsonrpc: "2.0",
      id: 7,
      method: "tools/call",
      params: {
        name: "delete_note",
        arguments: { id: "note_does_not_exist" },
      },
    });
    expect(missingDelete.status).toBe(200);
    expect(missingDelete.payload.result?.isError).toBe(true);
    expect(missingDelete.payload.result?.content?.[0]?.text).toContain("list_notes");

    const invalidTag = await callMcp({
      jsonrpc: "2.0",
      id: 8,
      method: "tools/call",
      params: {
        name: "create_note",
        arguments: {
          account: "Lahore Traders",
          title: "Bad tag test",
          body: "Should be rejected by Zod enum.",
          tag: "invalid_tag",
        },
      },
    });
    expect(invalidTag.status).toBe(200);
    expect(
      invalidTag.payload.error !== undefined ||
        invalidTag.payload.result?.isError === true
    ).toBe(true);
  });

  it("handles concurrent create_note calls cleanly without mixing data", async () => {
    const accounts = Array.from({ length: 10 }, (_, i) => `Account-${i + 1}`);

    const createdList = await Promise.all(
      accounts.map((account, idx) =>
        callMcp({
          jsonrpc: "2.0",
          id: 200 + idx,
          method: "tools/call",
          params: {
            name: "create_note",
            arguments: {
              account,
              title: `Call with ${account}`,
              body: `Follow-up note specifically for ${account}.`,
              tag: "followup",
            },
          },
        })
      )
    );

    createdList.forEach(({ status, payload }, idx) => {
      const account = accounts[idx];
      expect(status).toBe(200);
      expect(payload.result?.isError).not.toBe(true);
      const note = (
        payload.result?.structuredContent as { note: { account: string } }
      ).note;
      expect(note.account).toBe(account);
    });
  });
});
