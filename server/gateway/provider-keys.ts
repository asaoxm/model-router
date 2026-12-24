import type { Hono } from "hono";
import { z } from "zod";
import type { CatalogIndex } from "../catalog/index";
import type { Clock } from "../core/clock";
import { GatewayError } from "../core/errors";
import type { FetchLike } from "../router/executor";
import { probeProvider } from "./provider-probe";

/** Provider keys typed into the console. Only the local gateway has one; a Worker uses secrets. */
export interface ProviderKeyStore {
  get(providerId: string): string | null;
  save(providerId: string, key: string): Promise<void>;
}

const keyBody = z.object({
  key: z.string().trim().min(8, "Enter a key with at least 8 characters.").max(1_000, "This key is too long.")
    .regex(/^[\x21-\x7e]+$/, "A key cannot contain spaces or line breaks."),
});

export function addProviderKeyRoute(app: Hono, deps: {
  routing: { catalog: CatalogIndex | null; configuredProviders: Set<string> };
  store?: ProviderKeyStore;
  keyFor?: (providerId: string) => string | null;
  clock: Clock;
  fetchImpl?: FetchLike;
}): void {
  app.put("/admin/api/providers/:id/key", async (c) => {
    const { catalog, configuredProviders } = deps.routing;
    if (!catalog) throw new GatewayError("not_configured", "The routing catalog is not loaded.", 503);
    const provider = catalog.getProvider(c.req.param("id"));
    if (!provider) throw GatewayError.notFound("Provider not found.");
    const { envVar, scheme } = provider.auth;
    if (scheme === "none" || !envVar) throw GatewayError.badRequest(`${provider.name} does not use a key.`);
    if (!deps.store) throw new GatewayError("not_configured", `Keys cannot be saved here. Run \`wrangler secret put ${envVar}\` instead.`, 503);
    if (deps.keyFor?.(provider.id) && !deps.store.get(provider.id)) {
      throw GatewayError.badRequest(`${envVar} is already set in the environment, which comes first. Change it there.`);
    }
    const body = keyBody.safeParse(await c.req.json().catch(() => null));
    if (!body.success) throw GatewayError.badRequest(body.error.issues[0]?.message ?? "Enter a key.", "key");
    const { key } = body.data;
    // A free request catches a mistyped key now. Being offline does not stop a key from being saved.
    const probe = await probeProvider({ provider, apiKey: key, clock: deps.clock, ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}) });
    if (probe.keyRefused) throw GatewayError.badRequest(`${probe.message} It was not saved.`, "key");
    await deps.store.save(provider.id, key);
    configuredProviders.add(provider.id);
    return c.json({ ok: true, tail: `…${key.slice(-4)}` });
  });
}
