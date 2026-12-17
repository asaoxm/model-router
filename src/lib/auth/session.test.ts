import { afterEach, describe, expect, it, vi } from "vitest";
import {
  readLocalPolicy,
  readLocalPolicyVersions,
  readLocalRoutingPrompt,
  recordLocalPolicyVersion,
  writeLocalPolicy,
  writeLocalRoutingPrompt,
} from "../api/queries";
import { GET as getRobotsTxt } from "../../app/robots.txt/route";
import { refreshAccessToken, safeNextPath } from "./session";
import { clearAuthSession, EXPIRY_MARGIN_MS, getAccessToken, setAuthSession } from "./token-store";

const USER = { id: "usr_1", email: "admin@example.com", role: "admin" as const };

function sessionBody(overrides: Record<string, unknown> = {}) {
  const now = Date.now();
  return {
    authenticated: true,
    tokenType: "Bearer",
    accessToken: "fresh-token",
    expiresIn: 900,
    expiresAt: now + 900_000,
    refreshExpiresAt: now + 7 * 24 * 60 * 60_000,
    user: USER,
    ...overrides,
  };
}

afterEach(() => {
  clearAuthSession();
  vi.unstubAllGlobals();
});

describe("access token store", () => {
  it("treats a token inside the expiry margin as absent", () => {
    setAuthSession({ accessToken: "soon", expiresAt: Date.now() + EXPIRY_MARGIN_MS - 1_000, user: USER });
    expect(getAccessToken()).toBeNull();

    setAuthSession({ accessToken: "good", expiresAt: Date.now() + EXPIRY_MARGIN_MS + 60_000, user: USER });
    expect(getAccessToken()).toBe("good");
  });

  it("drops the memory token when a refresh is refused", async () => {
    setAuthSession({ accessToken: "stale", expiresAt: Date.now() + 900_000, user: USER });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ error: { message: "Sign in to continue." } }), { status: 401 })),
    );

    await expect(refreshAccessToken()).resolves.toBeNull();
    expect(getAccessToken()).toBeNull();
  });
});

describe("single-flight refresh", () => {
  it("turns concurrent 401s into exactly one refresh call", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(sessionBody()), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const tokens = await Promise.all([refreshAccessToken(), refreshAccessToken(), refreshAccessToken()]);

    expect(tokens).toEqual(["fresh-token", "fresh-token", "fresh-token"]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("post-login destination", () => {
  it("accepts only same-origin absolute paths", () => {
    expect(safeNextPath("?next=%2Fmodels%3Ffree%3D1")).toBe("/models?free=1");
    expect(safeNextPath("?next=%2F%2Fevil.test")).toBe("/dashboard");
    expect(safeNextPath("?next=https%3A%2F%2Fevil.test%2Flogin")).toBe("/dashboard");
    expect(safeNextPath("")).toBe("/dashboard");
  });
});

describe("browser-local routing policy", () => {
  afterEach(() => {
    window.localStorage.clear();
  });

  it("persists routing policy and bounded version history in localStorage", () => {
    expect(readLocalPolicy()).toBeNull();
    expect(readLocalPolicyVersions()).toBeNull();

    const policy = {
      preset: "cheapest" as const,
      fallbacks: [],
      rules: [],
      advancedYaml: null,
      updatedAt: 1_700_000_000_000,
    };
    writeLocalPolicy(policy);
    recordLocalPolicyVersion(policy);

    expect(readLocalPolicy()).toEqual(policy);
    const versions = readLocalPolicyVersions();
    expect(versions).toHaveLength(1);
    expect(versions?.[0]?.policy).toEqual(policy);
    expect(versions?.[0]?.note).toContain("cheapest");

    writeLocalRoutingPrompt("Optimize a SQL join cleanly.");
    expect(readLocalRoutingPrompt()).toBe("Optimize a SQL join cleanly.");
    recordLocalPolicyVersion(policy, "Saved in browser");
    const withPrompt = readLocalPolicyVersions();
    expect(withPrompt).toHaveLength(2);
    expect(withPrompt?.[0]?.samplePrompt).toBe("Optimize a SQL join cleanly.");
  });

  it("serves strict Disallow: / in robots.txt by default and toggles cleanly with ALLOW_SEARCH_INDEXING", async () => {
    const prev = process.env.ALLOW_SEARCH_INDEXING;
    try {
      delete process.env.ALLOW_SEARCH_INDEXING;
      const blockedRes = getRobotsTxt();
      const blockedText = await blockedRes.text();
      expect(blockedRes.headers.get("X-Robots-Tag")).toContain("noindex");
      expect(blockedText).toContain("User-agent: *\nDisallow: /");

      process.env.ALLOW_SEARCH_INDEXING = "true";
      const openRes = getRobotsTxt();
      const openText = await openRes.text();
      expect(openRes.headers.get("X-Robots-Tag")).toBe("index, follow");
      expect(openText).toContain("Allow: /");
    } finally {
      if (prev === undefined) delete process.env.ALLOW_SEARCH_INDEXING;
      else process.env.ALLOW_SEARCH_INDEXING = prev;
    }
  });
});
