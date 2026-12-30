import { Hono, type Context } from "hono";
import { z } from "zod";
import type { CatalogWatchStatus } from "../../src/lib/api/schemas";
import { GatewayError } from "../core/errors";
import type { CatalogWatch } from "../catalog/watch/watcher";
import type { CatalogStatus } from "./app";

/** "Check now", and the answers to changes that wait for one. The daily check runs in the local gateway only. */
export function createWatchApi(deps: { watch: { current: CatalogWatch | null }; catalog: CatalogStatus }): Hono {
  const app = new Hono();
  const needed = (): CatalogWatch => {
    if (!deps.watch.current) throw new GatewayError("not_configured", "This gateway uses the catalog it was built with, so there is nothing to check.", 503);
    return deps.watch.current;
  };
  const read = async <T>(c: Context, schema: z.ZodType<T>): Promise<T> => {
    const parsed = schema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) throw GatewayError.badRequest(parsed.error.issues[0]?.message ?? "Invalid request.");
    return parsed.data;
  };
  const status = async (c: Context) => c.json(await needed().status());

  app.get("/admin/api/catalog/watch", async (c) => deps.watch.current ? status(c) : c.json({
    available: false, auto: false, checking: false, checkedAt: null, canGoBack: false, sources: [], held: [], news: [], unlisted: [],
  } satisfies CatalogWatchStatus));

  app.post("/admin/api/catalog/refresh", async (c) => {
    await needed().check();
    const { sources } = await needed().status();
    const failed = sources.find(({ name, ok }) => name === "models.dev" && !ok);
    if (failed) throw new GatewayError("upstream_error", `The model list could not be read: ${failed.message} Nothing was changed.`, 502);
    return c.json({ catalogVersion: deps.catalog.version, catalogUpdatedAt: deps.catalog.updatedAt, size: deps.catalog.size });
  });

  app.post("/admin/api/catalog/watch/decide", async (c) => {
    const { id, use } = await read(c, z.object({ id: z.string().min(1).max(4_000), use: z.boolean() }).strict());
    await needed().decide(id, use);
    return status(c);
  });

  app.post("/admin/api/catalog/watch/back", async (c) => { await needed().back(); return status(c); });

  app.post("/admin/api/catalog/watch/auto", async (c) => {
    await needed().setAuto((await read(c, z.object({ on: z.boolean() }).strict())).on);
    return status(c);
  });

  return app;
}
