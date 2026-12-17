/**
 * Local D1 + Queues suite, no Cloudflare account involved.
 *
 * Starts `wrangler dev` (local/workerd, Miniflare-backed D1 and Queues),
 * creates and starts a benchmark through the admin API, lets the queue consumer
 * settle it without calling `/step`, then restarts the worker and checks the
 * run survived in the local D1 database.
 *
 * Requires an OpenNext build: `npm run build:worker` (or `npm run preview`).
 */
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";

const PORT = Number(process.env.D1_SUITE_PORT ?? 8788);
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = "d1-suite-token";
const PERSIST = ".wrangler/d1-suite";
const TERMINAL = new Set(["completed", "failed", "cancelled"]);

const failures: string[] = [];
function check(name: string, ok: boolean, detail = ""): void {
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures.push(name);
}

function startWorker(): ChildProcess {
  const child = spawn(
    "npx",
    ["wrangler", "dev", "--port", String(PORT), "--persist-to", PERSIST, "--var", `ADMIN_TOKEN:${TOKEN}`],
    { cwd: process.cwd(), env: process.env, stdio: ["ignore", "pipe", "pipe"] },
  );
  child.stdout?.on("data", (chunk: Buffer) => process.stdout.write(`[worker] ${chunk}`));
  child.stderr?.on("data", (chunk: Buffer) => process.stderr.write(`[worker] ${chunk}`));
  return child;
}

async function stopWorker(child: ChildProcess | null): Promise<void> {
  if (!child || child.exitCode !== null) return;
  const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
  child.kill("SIGTERM");
  const timedOut = await Promise.race([exited.then(() => false), delay(15_000).then(() => true)]);
  if (timedOut) {
    child.kill("SIGKILL");
    await exited;
  }
}

async function waitForHealth(deadlineMs = 120_000): Promise<void> {
  const until = Date.now() + deadlineMs;
  while (Date.now() < until) {
    try {
      const response = await fetch(`${BASE}/health`, { signal: AbortSignal.timeout(2_000) });
      if (response.ok) return;
    } catch {
      // Not listening yet.
    }
    await delay(500);
  }
  throw new Error(`wrangler dev did not become healthy at ${BASE} within ${deadlineMs}ms.`);
}

const headers = { "content-type": "application/json", authorization: `Bearer ${TOKEN}` };

async function api<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const response = await fetch(`${BASE}/admin/api/bench${path}`, {
    method: init.method ?? "GET",
    headers,
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`${init.method ?? "GET"} ${path} -> ${response.status}: ${text}`);
  return JSON.parse(text) as T;
}

interface RunBody {
  id: string;
  status: string;
  summary: { tasks?: number } | null;
}

interface DetailBody {
  run: RunBody;
  counts: { done: number; failed: number; skipped: number; pending: number; leased: number };
}

async function main(): Promise<void> {
  if (!existsSync(".open-next/worker.js")) {
    throw new Error("No OpenNext build found. Run `npm run build:worker` first.");
  }

  let worker: ChildProcess | null = null;
  try {
    console.log(`Starting wrangler dev on ${BASE} with ${PERSIST} (local D1 + queue).`);
    worker = startWorker();
    await waitForHealth();

    const created = await api<RunBody>("/runs", {
      method: "POST",
      body: {
        suiteId: "builtin-smoke",
        taskLimit: 6,
        sampleSeed: 0,
        candidates: [{ kind: "router", routerId: "router/rules" }],
        pinProvider: true,
        temperature: 0,
        maxTokens: 128,
        repeats: 1,
        concurrency: 2,
        perProviderConcurrency: 1,
        budgetUsd: 0.01,
      },
    });
    check("run created", created.status === "ready", created.status);

    const started = await api<RunBody>(`/runs/${created.id}/start`, { method: "POST", body: {} });
    check("start returns running", started.status === "running", started.status);

    // No /step calls from here: the queue consumer must drive the run.
    let detail = await api<DetailBody>(`/runs/${created.id}`);
    const until = Date.now() + 90_000;
    while (!TERMINAL.has(detail.run.status) && Date.now() < until) {
      await delay(1_000);
      detail = await api<DetailBody>(`/runs/${created.id}`);
    }
    check("queue consumer settled the run without /step", detail.run.status === "completed", detail.run.status);
    // Without a catalog on the Worker every item fails fast; what matters here
    // is that the consumer processed them and the counts reached D1.
    const processed = detail.counts.done + detail.counts.failed + detail.counts.skipped;
    check("items were processed and persisted", processed > 0, `${processed} of 6`);
    check("no item is left pending", detail.counts.pending === 0 && detail.counts.leased === 0);
    const countsBefore = { ...detail.counts };

    await stopWorker(worker);
    worker = null;

    // A fresh worker, same local D1 file: the run must still be there.
    worker = startWorker();
    await waitForHealth();
    const reloaded = await api<DetailBody>(`/runs/${created.id}`);
    check("run survived a worker restart (D1)", reloaded.run.id === created.id);
    check("run status survived the restart", reloaded.run.status === "completed", reloaded.run.status);
    check(
      "item counts survived the restart",
      reloaded.counts.done === countsBefore.done &&
        reloaded.counts.failed === countsBefore.failed &&
        reloaded.counts.skipped === countsBefore.skipped,
      `${reloaded.counts.done} done / ${reloaded.counts.failed} failed / ${reloaded.counts.skipped} skipped`,
    );
    check("run is listed after the restart", (await api<RunBody[]>("/runs")).some((run) => run.id === created.id));
  } finally {
    await stopWorker(worker);
  }

  console.log(failures.length === 0 ? "\nD1 + queue suite passed." : `\n${failures.length} check(s) failed.`);
  process.exit(failures.length === 0 ? 0 : 1);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
