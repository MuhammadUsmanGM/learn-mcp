import { App } from "@modelcontextprotocol/ext-apps";
import { useCallback, useEffect, useRef, useState } from "react";

export interface McpToolResultPayload {
  structuredContent?: Record<string, unknown>;
  content?: Array<{ type: string; text?: string }>;
  isError?: boolean;
}

export interface SafeAreaInsets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

function extractStructuredPayload<T>(result: McpToolResultPayload): T | null {
  if (result.structuredContent && typeof result.structuredContent === "object") {
    return result.structuredContent as T;
  }
  const firstText = result.content?.find(
    (c) => c.type === "text" && typeof c.text === "string"
  )?.text;
  if (firstText) {
    try {
      const parsed = JSON.parse(firstText);
      if (parsed && typeof parsed === "object") {
        return parsed as T;
      }
    } catch {
      // Plain text summary only
    }
  }
  return null;
}

function extractErrorText(result: McpToolResultPayload): string | null {
  if (!result.isError) return null;
  const firstText = result.content?.find(
    (c) => c.type === "text" && typeof c.text === "string"
  )?.text;
  return firstText ?? "Tool call failed.";
}

function applyTheme(theme: string | undefined) {
  const isDark =
    theme === "dark" ||
    (!theme &&
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-color-scheme: dark)").matches);
  document.documentElement.classList.toggle("dark", Boolean(isDark));
}

/**
 * Standard @modelcontextprotocol/ext-apps React hook.
 * Connects to Claude, ChatGPT, or any MCP Apps host without client-specific APIs.
 */
export function useMcpApp<T>(widgetName: string) {
  const appRef = useRef<App | null>(null);
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [connected, setConnected] = useState(false);
  const [insets, setInsets] = useState<SafeAreaInsets>({
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
  });

  useEffect(() => {
    const app = new App({ name: widgetName, version: "0.1.0" }, {}, { autoResize: true });
    appRef.current = app;

    app.ontoolresult = (result) => {
      const payload = result as unknown as McpToolResultPayload;
      const errText = extractErrorText(payload);
      if (errText) {
        setError(errText);
        return;
      }
      setError(null);
      const parsed = extractStructuredPayload<T>(payload);
      if (parsed) {
        setData(parsed);
      }
    };

    app.onhostcontextchanged = (ctx) => {
      if (ctx?.theme) {
        applyTheme(ctx.theme);
      }
      if (ctx?.safeAreaInsets) {
        setInsets({
          top: ctx.safeAreaInsets.top ?? 0,
          right: ctx.safeAreaInsets.right ?? 0,
          bottom: ctx.safeAreaInsets.bottom ?? 0,
          left: ctx.safeAreaInsets.left ?? 0,
        });
      }
    };

    // Optional local browser preview fallback (?payload=<json>)
    try {
      const urlPayload = new URLSearchParams(window.location.search).get("payload");
      if (urlPayload) {
        setData(JSON.parse(urlPayload) as T);
      }
    } catch {
      // Ignore malformed preview query
    }

    applyTheme(undefined);

    app
      .connect()
      .then(() => {
        setConnected(true);
        const ctx = app.getHostContext();
        if (ctx?.theme) {
          applyTheme(ctx.theme);
        }
        if (ctx?.safeAreaInsets) {
          setInsets({
            top: ctx.safeAreaInsets.top ?? 0,
            right: ctx.safeAreaInsets.right ?? 0,
            bottom: ctx.safeAreaInsets.bottom ?? 0,
            left: ctx.safeAreaInsets.left ?? 0,
          });
        }
      })
      .catch(() => {
        // Standalone preview mode without an MCP host
        setConnected(false);
      });
  }, [widgetName]);

  const callServerTool = useCallback(
    async <R = Record<string, unknown>>(
      name: string,
      args: Record<string, unknown>
    ): Promise<{ ok: true; data: R | null; text: string } | { ok: false; error: string }> => {
      const app = appRef.current;
      if (!app) {
        return { ok: false, error: "Widget is not connected to an MCP host." };
      }
      try {
        const res = (await app.callServerTool({
          name,
          arguments: args,
        })) as unknown as McpToolResultPayload;
        const errText = extractErrorText(res);
        if (errText) {
          return { ok: false, error: errText };
        }
        const text =
          res.content?.find((c) => c.type === "text" && typeof c.text === "string")?.text ??
          "";
        return {
          ok: true,
          data: extractStructuredPayload<R>(res),
          text,
        };
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : "Tool call failed.",
        };
      }
    },
    []
  );

  const sendMessage = useCallback(async (text: string) => {
    const app = appRef.current;
    if (!app) return;
    try {
      await app.sendMessage({
        role: "user",
        content: [{ type: "text", text }],
      });
    } catch {
      // Ignore if host does not support sendMessage
    }
  }, []);

  return {
    data,
    setData,
    error,
    setError,
    connected,
    insets,
    callServerTool,
    sendMessage,
  };
}
