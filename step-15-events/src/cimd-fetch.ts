import type { ClientMetadataResourceFetch } from "@better-auth/oauth-provider";

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

function isPrivateOrDisallowedHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  if (
    lower === "localhost" ||
    lower.endsWith(".localhost") ||
    lower.endsWith(".local") ||
    lower === "0.0.0.0" ||
    lower === "::1" ||
    lower === "[::1]"
  ) {
    return true;
  }

  // Block RFC 6890 / private IPv4 literals
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(lower);
  if (ipv4) {
    const [a, b] = [Number(ipv4[1]), Number(ipv4[2])];
    if (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127)
    ) {
      return true;
    }
  }

  return false;
}

/**
 * Safe fetch transport for Better Auth's CIMD plugin.
 * - Requires HTTPS on non-private hosts.
 * - Uses redirect: "manual" and explicitly rejects 301/302/303/307/308 redirects.
 * - Allows 304 Not Modified so Better Auth can revalidate cached metadata with If-None-Match.
 */
export function createCimdMetadataFetcher(
  baseFetch: typeof fetch = fetch
): ClientMetadataResourceFetch {
  return async (input, init) => {
    const rawUrl =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url;

    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      throw new Error(`Invalid CIMD metadata URL: ${rawUrl}`);
    }

    if (parsed.protocol !== "https:") {
      throw new Error(`CIMD metadata URL must use HTTPS: ${parsed.protocol}`);
    }

    if (parsed.username || parsed.password) {
      throw new Error("CIMD metadata URL must not contain credentials.");
    }

    if (isPrivateOrDisallowedHost(parsed.hostname)) {
      throw new Error(`CIMD metadata host is not allowed: ${parsed.hostname}`);
    }

    const response = await baseFetch(input, {
      ...init,
      redirect: "manual",
    });

    if (REDIRECT_STATUSES.has(response.status)) {
      throw new Error(
        `CIMD metadata fetch refused redirect (${response.status}) for ${parsed.origin}${parsed.pathname}`
      );
    }

    if (response.status === 304) {
      return response;
    }

    return response;
  };
}
