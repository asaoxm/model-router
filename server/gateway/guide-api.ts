import { Hono, type Context } from "hono";
import type { z } from "zod";
import { guideConsentInputSchema, guideOutcomeSchema, guideTaskInputSchema, type GuideMe } from "../../src/lib/api/schemas";
import type { Clock } from "../core/clock";
import { GatewayError } from "../core/errors";
import type { GuideStore } from "../guide/store";

const TASK_ID = /^[\w-]{1,64}$/;

/** A person's own saved tasks. Every query is limited to the caller's id; there is no way to ask for someone else's. */
export function createGuideApi(deps: { guide: { store: GuideStore | null }; clock: Clock }): Hono {
  const app = new Hono();

  /** Saving needs a database and a person: the shared admin token and open local mode belong to nobody. */
  function mine(c: Context): { store: GuideStore; userId: string } {
    const userId = c.get("caller").id;
    if (!deps.guide.store || !userId) throw GatewayError.forbidden("Sign in with an account to save tasks.");
    return { store: deps.guide.store, userId };
  }

  app.get("/admin/api/guide/me", async (c) => {
    c.header("Cache-Control", "no-store");
    const { store } = deps.guide;
    const userId = c.get("caller").id;
    if (!store || !userId) return c.json({ canSave: false, consent: null, saved: 0 } satisfies GuideMe);
    return c.json({ canSave: true, consent: await store.consent(userId), saved: await store.count(userId) } satisfies GuideMe);
  });

  app.put("/admin/api/guide/consent", async (c) => {
    const { store, userId } = mine(c);
    await store.setConsent(userId, (await read(c, guideConsentInputSchema)).agreed, deps.clock.now());
    return c.json({ canSave: true, consent: await store.consent(userId), saved: await store.count(userId) } satisfies GuideMe);
  });

  app.get("/admin/api/guide/tasks", async (c) => {
    c.header("Cache-Control", "no-store");
    const { store, userId } = mine(c);
    return c.json({ tasks: await store.list(userId) });
  });

  app.put("/admin/api/guide/tasks/:id", async (c) => {
    const { store, userId } = mine(c);
    const saved = await store.save(userId, taskId(c), await read(c, guideTaskInputSchema), deps.clock.now());
    if (!saved) throw GatewayError.forbidden("This task was not saved. You have not agreed to saving, or you have reached the limit.");
    return c.json({ ok: true });
  });

  app.put("/admin/api/guide/tasks/:id/outcome", async (c) => {
    const { store, userId } = mine(c);
    if (!(await store.saveOutcome(userId, taskId(c), await read(c, guideOutcomeSchema), deps.clock.now()))) throw GatewayError.notFound("Saved task not found.");
    return c.json({ ok: true });
  });

  app.delete("/admin/api/guide/tasks", async (c) => {
    const { store, userId } = mine(c);
    return c.json({ ok: true, deleted: await store.clear(userId) });
  });

  return app;
}

function taskId(c: Context): string {
  const id = c.req.param("id") ?? "";
  if (!TASK_ID.test(id)) throw GatewayError.badRequest("Invalid task id.", "id");
  return id;
}

async function read<T>(c: Context, schema: z.ZodType<T>): Promise<T> {
  const parsed = schema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) throw GatewayError.badRequest(parsed.error.issues[0]?.message ?? "Invalid request.", parsed.error.issues[0]?.path.join("."));
  return parsed.data;
}
