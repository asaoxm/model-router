import type { z } from "zod";
import { ADMIN_BASE, refreshAccessToken } from "@/lib/auth/session";
import { getAccessToken } from "@/lib/auth/token-store";

export { ADMIN_BASE };

export const USE_MOCKS = process.env.NEXT_PUBLIC_USE_MOCKS === "true";

const origin = process.env.NEXT_PUBLIC_API_BASE ?? "";
export const API_BASE = `${origin}/api/v1`;

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

function messageFrom(body: unknown): string | null {
  if (typeof body !== "object" || body === null) return null;
  const direct = (body as { message?: unknown }).message;
  if (typeof direct === "string") return direct;
  const nested = (body as { error?: { message?: unknown } }).error?.message;
  return typeof nested === "string" ? nested : null;
}

async function parse<T>(response: Response, schema: z.ZodType<T>): Promise<T> {
  const text = await response.text();
  let body: unknown = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  if (!response.ok) {
    const message =
      messageFrom(body) ??
      (response.status === 401 ? "Sign in to continue." : `The gateway returned ${response.status}.`);
    throw new ApiError(response.status, message, body);
  }
  return schema.parse(body);
}

type Method = "GET" | "POST" | "PUT" | "DELETE";

async function send(method: Method, path: string, body: unknown, signal?: AbortSignal): Promise<Response> {
  const headers = new Headers({ Accept: "application/json" });
  const token = getAccessToken();
  if (token) headers.set("Authorization", `Bearer ${token}`);
  if (body !== undefined) headers.set("Content-Type", "application/json");
  if (method !== "GET") headers.set("x-mr-csrf", "1");

  return fetch(`${ADMIN_BASE}${path}`, {
    method,
    signal,
    credentials: "same-origin",
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

/** `/auth/*` authenticates itself; a 401 there must never trigger a refresh loop. */
function isAuthPath(path: string): boolean {
  return path.startsWith("/auth/");
}

function redirectToLogin(): void {
  if (typeof window === "undefined" || window.location.pathname === "/control") return;
  const next = `${window.location.pathname}${window.location.search}`;
  // A full page load on purpose: it drops the in-memory session and every cached
  // query, which client-side navigation would keep.
  window.location.assign(new URL(`/control?next=${encodeURIComponent(next)}`, window.location.origin));
}

async function request<T>(
  method: Method,
  path: string,
  body: unknown,
  schema: z.ZodType<T>,
  signal: AbortSignal | undefined,
  retried = false,
): Promise<T> {
  let response: Response;
  try {
    response = await send(method, path, body, signal);
  } catch (error) {
    if ((error as Error).name === "AbortError") throw error;
    throw new ApiError(0, "Can't reach the gateway.", error);
  }

  // One retry after a single-flight refresh, then the browser goes to sign in.
  if (response.status === 401 && !retried && !isAuthPath(path)) {
    const token = await refreshAccessToken();
    if (token) return request(method, path, body, schema, signal, true);
    redirectToLogin();
  }

  return parse(response, schema);
}

export async function apiGet<T>(path: string, schema: z.ZodType<T>, signal?: AbortSignal): Promise<T> {
  return request("GET", path, undefined, schema, signal);
}

export async function apiSend<T>(
  method: "POST" | "PUT" | "DELETE",
  path: string,
  body: unknown,
  schema: z.ZodType<T>,
): Promise<T> {
  return request(method, path, body, schema, undefined);
}

export const encodeId = (id: string) => encodeURIComponent(id);
