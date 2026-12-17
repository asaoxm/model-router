/**
 * Local D1 (+ Queues, when configured) suite, no Cloudflare account involved.
 *
 * Starts `wrangler dev` (local/workerd, Miniflare-backed D1 and Queues),
 * creates and starts a benchmark through the admin API, and lets it settle,
 * then restarts the worker and checks the run survived in the local D1 database.
 * With a `queues` block in wrangler.jsonc the consumer must settle the run with
 * no `/step` call. The free-tier config has no queue (decision 0023), so the
 * suite then drives the run as the console does: `/step` while it runs, then
 * `/finalize` until it completes (the Worker never finalizes inside `/step`).
 *
 * Requires an OpenNext build: `npm run build:worker` (or `npm run preview`).
 */
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";

const PORT = Number(process.env.D1_SUITE_PORT ?? 8788);
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = "d1-suite-token";
const PERSIST = ".wrangler/d1-suite";
const TERMINAL = new Set(["completed", "failed", "cancelled"]);

/** Whether wrangler.jsonc declares Queues, ignoring commented-out lines. */
function queueConfigured(): boolean {
  const config = readFileSync("wrangler.jsonc", "utf8")
    .split("\n")
    .filter((line) => !line.trim().startsWith("//"))
    .join("\n");
  return /"queues"\s*:/.test(config);
}

const failures: string[] = [];
function check(name: string, ok: boolean, detail = ""): void {
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures.push(name);
}

function startWorker(): ChildProcess {
  const child = spawn(
    "npx",
    ["wrangler", "dev", "--port", String(PORT), "--persist-to", PERSIST, "--var", `ADMIN_TOKEN:${TOKEN}`],
    // Its own process group, so stopping it also stops wrangler and workerd
    // under npx; otherwise they outlive the suite and keep the port.
    { cwd: process.cwd(), env: process.env, stdio: ["ignore", "pipe", "pipe"], detached: true },
  );
  child.stdout?.on("data", (chunk: Buffer) => process.stdout.write(`[worker] ${chunk}`));
  child.stderr?.on("data", (chunk: Buffer) => process.stderr.write(`[worker] ${chunk}`));
  return child;
}

async function stopWorker(child: ChildProcess | null): Promise<void> {
  if (!child || child.exitCode !== null) return;
  const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
  signalGroup(child, "SIGTERM");
  const timedOut = await Promise.race([exited.then(() => false), delay(15_000).then(() => true)]);
  if (timedOut) {
    signalGroup(child, "SIGKILL");
    await exited;
  }
}

function signalGroup(child: ChildProcess, signal: NodeJS.Signals): void {
  try {
    if (child.pid !== undefined) process.kill(-child.pid, signal);
  } catch {
    child.kill(signal);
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
    const withQueue = queueConfigured();
    console.log(`Starting wrangler dev on ${BASE} with ${PERSIST} (local D1${withQueue ? " + queue" : "; no queue, driving with /step"}).`);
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

    // With a queue, no /step calls from here: the consumer must drive the run.
    let detail = await api<DetailBody>(`/runs/${created.id}`);
    const until = Date.now() + 90_000;
    while (!TERMINAL.has(detail.run.status) && Date.now() < until) {
      if (withQueue) await delay(1_000);
      else if (detail.run.status === "finalizing") await api(`/runs/${created.id}/finalize`, { method: "POST", body: {} });
      else await api(`/runs/${created.id}/step`, { method: "POST", body: {} });
      detail = await api<DetailBody>(`/runs/${created.id}`);
    }
    check(
      withQueue ? "queue consumer settled the run without /step" : "/step and /finalize settled the run",
      detail.run.status === "completed",
      detail.run.status,
    );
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

  console.log(failures.length === 0 ? `\nD1${queueConfigured() ? " + queue" : ""} suite passed.` : `\n${failures.length} check(s) failed.`);
  process.exit(failures.length === 0 ? 0 : 1);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
