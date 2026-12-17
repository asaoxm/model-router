import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { ApiError, apiGet } from "@/lib/api/client";
import { clearAuthSession, getAccessToken } from "./token-store";

/**
 * The 401 interceptor is the piece that has to be exactly right: refresh once,
 * replay once, then give up. Two refreshes would rotate a single-use token
 * twice and revoke the family.
 */

const schema = z.object({ ok: z.boolean() });

function sessionBody() {
  const now = Date.now();
  return {
    authenticated: true,
    tokenType: "Bearer",
    accessToken: "fresh-token",
    expiresIn: 900,
    expiresAt: now + 900_000,
    refreshExpiresAt: now + 7 * 24 * 60 * 60_000,
    user: { id: "usr_1", email: "admin@example.com", role: "admin" },
  };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

afterEach(() => {
  clearAuthSession();
  vi.unstubAllGlobals();
});

describe("API client 401 handling", () => {
  it("refreshes once and replays the request", async () => {
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        calls.push(url);
        if (url.endsWith("/auth/refresh")) return json(sessionBody());
        if (calls.filter((call) => call.endsWith("/settings")).length === 1) {
          return json({ error: { message: "Sign in to continue." } }, 401);
        }
        return json({ ok: true });
      }),
    );

    await expect(apiGet("/settings", schema)).resolves.toEqual({ ok: true });

    expect(calls.filter((call) => call.endsWith("/auth/refresh"))).toHaveLength(1);
    expect(calls.filter((call) => call.endsWith("/settings"))).toHaveLength(2);
    expect(getAccessToken()).toBe("fresh-token");
  });

  it("never refreshes for an auth endpoint, so a bad login cannot loop", async () => {
    const urls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        urls.push(String(input));
        return json({ error: { message: "That email and password do not match." } }, 401);
      }),
    );

    await expect(apiGet("/auth/me", schema)).rejects.toBeInstanceOf(ApiError);
    expect(urls).toHaveLength(1);
    expect(urls[0]).toContain("/auth/me");
  });
});
