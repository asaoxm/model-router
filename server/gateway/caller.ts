import type { Context } from "hono";
import type { Config } from "../config/config";
import { GatewayError } from "../core/errors";

/** Who is calling the admin API. `id` is null for the shared admin token, the demo account and open local mode. */
export interface Caller {
  id: string | null;
  role: "admin" | "member";
}

declare module "hono" {
  interface ContextVariableMap {
    caller: Caller;
  }
}

export function isLoopbackHost(host: string): boolean {
  const hostname = host.replace(/:\d+$/, "").replace(/^\[|\]$/g, "").toLowerCase();
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "::1" || hostname === "";
}

/** True when a local gateway is reached from outside, such as through a Cloudflare Tunnel. */
export function isRemote(c: Context, runtime: Config["runtime"]): boolean {
  return runtime === "local" && (!isLoopbackHost(c.req.header("host") ?? "") || c.req.header("cf-connecting-ip") !== undefined);
}

/** True when the request came in on the one public address the owner configured (PUBLIC_ORIGIN). */
export function onPublicHost(c: Context, publicOrigin: string | null): boolean {
  return publicOrigin !== null && c.req.header("host")?.toLowerCase() === new URL(publicOrigin).host;
}

/**
 * Everything a member may call. Any other admin route is refused, so a route added later is closed to
 * members until someone lists it here (decision 0055).
 */
const MEMBER_ROUTES: readonly (readonly [method: string, path: RegExp])[] = [
  ["GET", /^\/admin\/api\/status$/],
  ["POST", /^\/admin\/api\/routing\/recommend$/],
  ["POST", /^\/admin\/api\/routing\/optimize$/],
  ["GET", /^\/admin\/api\/guide\/(?:me|tasks)$/],
  ["PUT", /^\/admin\/api\/guide\/consent$/],
  ["DELETE", /^\/admin\/api\/guide\/tasks$/],
  ["PUT", /^\/admin\/api\/guide\/tasks\/[\w-]{1,64}(?:\/outcome)?$/],
];

export function assertMemberRoute(c: Context): void {
  const path = new URL(c.req.url).pathname;
  if (!MEMBER_ROUTES.some(([method, pattern]) => method === c.req.method && pattern.test(path))) {
    throw GatewayError.forbidden("Only the owner can do this.");
  }
}
