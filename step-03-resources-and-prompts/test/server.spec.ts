import { LATEST_PROTOCOL_VERSION } from "@modelcontextprotocol/server";
import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

interface JsonRpcResponse {
  jsonrpc: string;
  id: number | string;
  result?: {
    tools?: Array<{
      name: string;
      annotations?: {
        readOnlyHint?: boolean;
        destructiveHint?: boolean;
      };
    }>;
    resources?: Array<{
      uri: string;
      name: string;
      mimeType?: string;
    }>;
    resourceTemplates?: Array<{
      uriTemplate: string;
      name: string;
      mimeType?: string;
    }>;
    contents?: Array<{
      uri: string;
      mimeType?: string;
      text?: string;
    }>;
    prompts?: Array<{
      name: string;
      description?: string;
      arguments?: Array<{ name: string; required?: boolean }>;
    }>;
    messages?: Array<{
      role: string;
      content: { type: string; text?: string };
    }>;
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

describe("learn-mcp-step-03", () => {
  it("returns health metadata on GET / and 404 on unknown routes", async () => {
    const health = await exports.default.fetch("http://localhost/");
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({
      ok: true,
      server: "learn-mcp-step-03",
      mcpEndpoint: "/mcp",
    });

    const missing = await exports.default.fetch("http://localhost/unknown");
    expect(missing.status).toBe(404);
  });

  it("keeps all four notes tools with accurate annotations", async () => {
    const { status, payload } = await callMcp({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/list",
      params: {},
    });

    expect(status).toBe(200);
    const byName = new Map((payload.result?.tools ?? []).map((t) => [t.name, t]));
    expect([...byName.keys()].sort()).toEqual([
      "create_note",
      "delete_note",
      "get_note",
      "list_notes",
    ]);
    expect(byName.get("list_notes")?.annotations?.readOnlyHint).toBe(true);
    expect(byName.get("delete_note")?.annotations?.destructiveHint).toBe(true);
  });

  it("publishes note://{id} resource template and serves created notes via resources/list and resources/read", async () => {
    const templates = await callMcp({
      jsonrpc: "2.0",
      id: 2,
      method: "resources/templates/list",
      params: {},
    });
    expect(templates.status).toBe(200);
    expect(
      templates.payload.result?.resourceTemplates?.some(
        (t) => t.uriTemplate === "note://{id}"
      )
    ).toBe(true);

    const created = await callMcp({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: {
        name: "create_note",
        arguments: {
          account: "Karachi Foods",
          title: "Q4 Wholesale Terms",
          body: "Agreed on 14-day net payment terms for bulk orders.",
          tag: "pricing",
        },
      },
    });
    expect(created.status).toBe(200);
    const noteId = (
      created.payload.result?.structuredContent as { note: { id: string } }
    ).note.id;
    const expectedUri = `note://${noteId}`;

    const listed = await callMcp({
      jsonrpc: "2.0",
      id: 4,
      method: "resources/list",
      params: {},
    });
    expect(listed.status).toBe(200);
    const resource = listed.payload.result?.resources?.find(
      (r) => r.uri === expectedUri
    );
    expect(resource).toBeDefined();
    expect(resource?.mimeType).toBe("text/plain");

    const read = await callMcp({
      jsonrpc: "2.0",
      id: 5,
      method: "resources/read",
      params: { uri: expectedUri },
    });
    expect(read.status).toBe(200);
    const content = read.payload.result?.contents?.[0];
    expect(content?.uri).toBe(expectedUri);
    expect(content?.text).toContain("BEGIN USER NOTE DATA");
    expect(content?.text).toContain("14-day net payment terms");

    const deleted = await callMcp({
      jsonrpc: "2.0",
      id: 6,
      method: "tools/call",
      params: {
        name: "delete_note",
        arguments: { id: noteId },
      },
    });
    expect(deleted.status).toBe(200);
    expect(deleted.payload.result?.isError).not.toBe(true);

    const readMissing = await callMcp({
      jsonrpc: "2.0",
      id: 7,
      method: "resources/read",
      params: { uri: expectedUri },
    });
    expect(readMissing.status).toBe(200);
    expect(readMissing.payload.error).toBeDefined();
  });

  it("lists summarize_notes prompt and returns messages with and without tag argument", async () => {
    const listed = await callMcp({
      jsonrpc: "2.0",
      id: 8,
      method: "prompts/list",
      params: {},
    });
    expect(listed.status).toBe(200);
    const prompt = listed.payload.result?.prompts?.find(
      (p) => p.name === "summarize_notes"
    );
    expect(prompt).toBeDefined();

    const allNotesPrompt = await callMcp({
      jsonrpc: "2.0",
      id: 9,
      method: "prompts/get",
      params: {
        name: "summarize_notes",
        arguments: {},
      },
    });
    expect(allNotesPrompt.status).toBe(200);
    const allText = allNotesPrompt.payload.result?.messages?.[0]?.content.text ?? "";
    expect(allText).toContain("list_notes");
    expect(allText).toContain("Cover all saved account notes");

    const pricingPrompt = await callMcp({
      jsonrpc: "2.0",
      id: 10,
      method: "prompts/get",
      params: {
        name: "summarize_notes",
        arguments: { tag: "pricing" },
      },
    });
    expect(pricingPrompt.status).toBe(200);
    const pricingText =
      pricingPrompt.payload.result?.messages?.[0]?.content.text ?? "";
    expect(pricingText).toContain('tag="pricing"');
    expect(pricingText).toContain('Focus only on notes tagged "pricing"');
  });
});
