import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CatalogIndex } from "../catalog/index";
import { snapshotSchema } from "../catalog/schema";
import { fixedClock } from "../core/clock";
import { errorResponseBody } from "../core/errors";
import type { FetchLike } from "../router/executor";
import { openProviderKeyFile } from "./local/provider-key-file";
import { addProviderKeyRoute, type ProviderKeyStore } from "./provider-keys";

const KEY = "test-secret-value-1234";
const provider = (id: string, name: string, scheme: string) => ({
  id, name, kind: scheme === "none" ? "local" : "openai-compatible", baseUrl: `https://${id}.example/v1`,
  auth: { scheme, envVar: scheme === "none" ? null : `${id.toUpperCase()}_API_KEY` },
  dataPolicy: { trainsOnData: null, retention: "unknown", zdr: false }, quirks: {},
});
const catalog = CatalogIndex.fromSnapshot(snapshotSchema.parse({
  version: "keys", generatedAt: 0, source: { name: "fixture", url: "https://models.dev/api.json", license: "MIT", attribution: "test" },
  counts: { providers: 2, models: 0, endpoints: 0 }, providers: [provider("groq", "Groq", "bearer"), provider("ollama", "Ollama", "none")],
  models: [], endpoints: [],
}));

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "provider-keys-")); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function setup(options: { status?: number | Error; store?: ProviderKeyStore | null; env?: string } = {}) {
  const configuredProviders = new Set<string>();
  const store = options.store === null ? undefined : options.store ?? openProviderKeyFile(join(dir, "nested/keys.json"));
  const app = new Hono();
  app.onError((error) => {
    const { status, body } = errorResponseBody(error);
    return Response.json(body, { status });
  });
  addProviderKeyRoute(app, {
    routing: { catalog, configuredProviders }, clock: fixedClock(0), ...(store ? { store } : {}),
    keyFor: (id) => options.env ?? store?.get(id) ?? null,
    fetchImpl: (async () => {
      if (options.status instanceof Error) throw options.status;
      return new Response(null, { status: options.status ?? 200 });
    }) as FetchLike,
  });
  const put = (id: string, body: unknown) => app.request(`/admin/api/providers/${id}/key`, {
    method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
  return { put, store, configuredProviders };
}

describe("saving a provider key", () => {
  it("saves the key, connects the provider and survives a restart", async () => {
    const { put, configuredProviders } = setup();
    const response = await put("groq", { key: ` ${KEY}\n` });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, tail: "…1234" });
    expect([...configuredProviders]).toEqual(["groq"]);
    const file = join(dir, "nested/keys.json");
    expect(openProviderKeyFile(file).get("groq")).toBe(KEY);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    // A saved key can be replaced.
    expect((await put("groq", { key: "another-secret-5678" })).status).toBe(200);
    expect(openProviderKeyFile(file).get("groq")).toBe("another-secret-5678");
  });

  it("does not save a key that the provider refuses, and never repeats it", async () => {
    const { put, store, configuredProviders } = setup({ status: 401 });
    const response = await put("groq", { key: KEY });
    const text = await response.text();
    expect(response.status).toBe(400);
    expect(text).toContain("It was not saved.");
    expect(text).not.toContain(KEY);
    expect(store!.get("groq")).toBeNull();
    expect(configuredProviders.size).toBe(0);
  });

  it("still saves when the provider cannot be reached", async () => {
    const { put, store } = setup({ status: new TypeError("offline") });
    expect((await put("groq", { key: KEY })).status).toBe(200);
    expect(store!.get("groq")).toBe(KEY);
  });

  it.each([[{ key: "short" }], [{ key: "has a space inside" }], [{}], [null]])("rejects %j", async (body) => {
    expect((await setup().put("groq", body)).status).toBe(400);
  });

  it("explains when a key cannot be saved", async () => {
    expect((await setup().put("nobody", { key: KEY })).status).toBe(404);
    expect(await (await setup().put("ollama", { key: KEY })).text()).toContain("does not use a key");
    expect(await (await setup({ env: "from-environment" }).put("groq", { key: KEY })).text()).toContain("already set in the environment");
    const worker = await setup({ store: null }).put("groq", { key: KEY });
    expect(worker.status).toBe(503);
    expect(await worker.text()).toContain("wrangler secret put GROQ_API_KEY");
  });

  it("refuses to replace a damaged key file, without quoting it", () => {
    const file = join(dir, "keys.json");
    writeFileSync(file, `{"groq": "${KEY}"`);
    let message = "";
    try { openProviderKeyFile(file); } catch (error) { message = (error as Error).message; }
    expect(message).toContain("not a valid provider key file");
    expect(message).not.toContain(KEY);
    expect(readFileSync(file, "utf8")).toContain(KEY);
  });
});
