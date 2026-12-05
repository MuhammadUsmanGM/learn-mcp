import { LATEST_PROTOCOL_VERSION } from "@modelcontextprotocol/server";
import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

interface JsonRpcResponse {
  jsonrpc: string;
  id: number | string;
  result?: {
    tools?: Array<{ name: string; description?: string }>;
    content?: Array<{ type: string; text?: string }>;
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

describe("learn-mcp-step-01", () => {
  it("returns health metadata on GET / and 404 on unknown routes", async () => {
    const health = await exports.default.fetch("http://localhost/");
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({
      ok: true,
      server: "learn-mcp-step-01",
      mcpEndpoint: "/mcp",
    });

    const missing = await exports.default.fetch("http://localhost/does-not-exist");
    expect(missing.status).toBe(404);
  });

  it("lists greet and get_time tools via tools/list", async () => {
    const { status, payload } = await callMcp({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/list",
      params: {},
    });

    expect(status).toBe(200);
    const names = payload.result?.tools?.map((t) => t.name) ?? [];
    expect(names).toContain("greet");
    expect(names).toContain("get_time");
  });

  it("greets a user by name", async () => {
    const { status, payload } = await callMcp({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: {
        name: "greet",
        arguments: { name: "Usman" },
      },
    });

    expect(status).toBe(200);
    expect(payload.result?.isError).not.toBe(true);
    expect(payload.result?.content?.[0]?.text).toContain("Hello, Usman!");
  });

  it("returns current time for UTC, a valid IANA timezone, and a recoverable error for an invalid timezone", async () => {
    const utcRes = await callMcp({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: {
        name: "get_time",
        arguments: {},
      },
    });
    expect(utcRes.status).toBe(200);
    expect(utcRes.payload.result?.isError).not.toBe(true);
    expect(utcRes.payload.result?.content?.[0]?.text).toContain("Current time in UTC:");

    const pktRes = await callMcp({
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: {
        name: "get_time",
        arguments: { timezone: "Asia/Karachi" },
      },
    });
    expect(pktRes.status).toBe(200);
    expect(pktRes.payload.result?.isError).not.toBe(true);
    expect(pktRes.payload.result?.content?.[0]?.text).toContain(
      "Current time in Asia/Karachi:"
    );

    const invalidRes = await callMcp({
      jsonrpc: "2.0",
      id: 5,
      method: "tools/call",
      params: {
        name: "get_time",
        arguments: { timezone: "Mars/Olympus_Mons" },
      },
    });
    expect(invalidRes.status).toBe(200);
    expect(invalidRes.payload.result?.isError).toBe(true);
    expect(invalidRes.payload.result?.content?.[0]?.text).toContain(
      'Invalid IANA timezone "Mars/Olympus_Mons"'
    );
  });

  it("handles 20 concurrent greet calls with no cross-request state leakage", async () => {
    const names = Array.from({ length: 20 }, (_, i) => `TenantUser-${String(i + 1).padStart(2, "0")}`);

    const responses = await Promise.all(
      names.map((name, idx) =>
        callMcp({
          jsonrpc: "2.0",
          id: 100 + idx,
          method: "tools/call",
          params: {
            name: "greet",
            arguments: { name },
          },
        })
      )
    );

    responses.forEach(({ status, payload }, idx) => {
      const expectedName = names[idx];
      const text = payload.result?.content?.[0]?.text ?? "";
      expect(status).toBe(200);
      expect(payload.id).toBe(100 + idx);
      expect(payload.result?.isError).not.toBe(true);
      expect(text).toContain(`Hello, ${expectedName}!`);

      for (const otherName of names) {
        if (otherName !== expectedName) {
          expect(text).not.toContain(otherName);
        }
      }
    });
  });
});
