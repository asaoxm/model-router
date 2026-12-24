/**
 * Next's server takes hundreds of milliseconds of CPU to start on a Worker, and the API needs none of it.
 * These requests go straight to the gateway. The rest, including OPTIONS, HEAD and paths that Next
 * would redirect, still go through Next.
 */
const METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE"]);
const PREFIXES = ["/api/v1", "/admin/api"];

export function isDirectRequest(method: string, pathname: string): boolean {
  if (pathname === "/health" || pathname === "/ready") return method === "GET";
  if (!METHODS.has(method) || pathname.endsWith("/") || /\/\/|\\/.test(pathname)) return false;
  return PREFIXES.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`));
}

/** Sent with every response. `next.config.ts` uses the same list for pages. */
export function securityHeaders(robots: string): Array<{ key: string; value: string }> {
  return [
    { key: "X-Content-Type-Options", value: "nosniff" },
    { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
    { key: "X-Frame-Options", value: "DENY" },
    { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
    { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
    { key: "Strict-Transport-Security", value: "max-age=63072000" },
    { key: "X-Robots-Tag", value: robots },
  ];
}

/** Adds the headers without reading the body, so streams still pass through. */
export function withSecurityHeaders(response: Response, robots: string): Response {
  const headers = new Headers(response.headers);
  for (const { key, value } of securityHeaders(robots)) headers.set(key, value);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}
