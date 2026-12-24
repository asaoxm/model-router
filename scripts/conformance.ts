/**
 * Cross-target conformance run.
 *
 *   npm run test:conformance                 # local and Worker
 *   npm run test:conformance -- --target local
 *   npm run test:conformance -- --require-worker
 *
 * Boots the mock upstream and a synthetic catalog, then drives the real
 * `openai` SDK against the Node server (`next start`) and, when a Worker build
 * exists, `wrangler dev`. Nothing leaves localhost and no provider key is
 * needed: the catalog's only provider points at the mock.
 *
 * Prerequisites: `npm run build` for the Node target, `npm run build:worker`
 * for the Worker target.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { dirname, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { buildConformanceCatalog } from "./conformance/catalog";
import { CONFORMANCE_CLIENT_TOKEN, runConformanceSuite, type ConformanceCheck } from "./conformance/suite";
import { startMockUpstream } from "./conformance/upstream";
import type { CatalogSnapshot } from "../server/catalog/schema";
import { checkedAsset, WORKER_CATALOG_ASSETS } from "../server/catalog/worker-assets";
import { loadCatalogIndex } from "../server/catalog/load";

type Target = "local" | "worker" | "all";

const LOCAL_PORT = Number(process.env.CONFORMANCE_LOCAL_PORT ?? 8791);
const WORKER_PORT = Number(process.env.CONFORMANCE_WORKER_PORT ?? 8793);
const WORKER_ASSET = `modelrouter-data/conformance-${process.pid}.json`;
const CATALOG_PATH = resolve(".wrangler/conformance", `catalog-${process.pid}.json`);
const WORKER_CATALOG_PATH = resolve(".open-next/assets", WORKER_ASSET);

function parseArgs(argv: string[]): { targets: Target[] } {
  const targetArg = argv.find((arg) => arg.startsWith("--target"));
  const raw = targetArg?.includes("=") ? targetArg.split("=")[1] : argv[argv.indexOf(targetArg ?? "") + 1];
  const target: Target = raw === "local" || raw === "worker" ? raw : "all";
  return {
    targets: target === "all" ? ["local", "worker"] : [target],
  };
}

function report(prefix: string, checks: readonly ConformanceCheck[]): number {
  let failed = 0;
  for (const check of checks) {
    if (!check.ok) failed += 1;
    console.log(`${check.ok ? "ok  " : "FAIL"} ${prefix}${check.name} — ${check.detail}`);
  }
  return failed;
}

function spawnServer(command: string, args: string[], env: NodeJS.ProcessEnv, prefix: string): ChildProcess {
  const child = spawn(command, args, {
    cwd: process.cwd(),
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout?.on("data", (chunk: Buffer) => {
    const text = chunk.toString().trim();
    if (text) console.log(`[${prefix}] ${text}`);
  });
  child.stderr?.on("data", (chunk: Buffer) => {
    const text = chunk.toString().trim();
    if (text) console.error(`[${prefix}] ${text}`);
  });
  return child;
}

async function stop(child: ChildProcess | null): Promise<void> {
  if (!child || child.exitCode !== null) return;
  const exited = new Promise<void>((resolveExit) => child.once("exit", () => resolveExit()));
  child.kill("SIGTERM");
  const timedOut = await Promise.race([exited.then(() => false), delay(10_000).then(() => true)]);
  if (timedOut) {
    child.kill("SIGKILL");
    await exited;
  }
}

/**
 * Refuse to start when the port is taken: the health check could pass against
 * another server and every check would test the wrong one. Binding the port the
 * way the server will catches listeners a request would miss, such as servers on
 * the Windows side of WSL.
 */
async function requireFreePort(port: number, envVar: string): Promise<void> {
  const free = await new Promise<boolean>((resolveFree) => {
    const probe = createServer();
    probe.once("error", () => resolveFree(false));
    probe.listen(port, () => probe.close(() => resolveFree(true)));
  });
  if (!free) throw new Error(`Port ${port} is already in use. Stop that server or set ${envVar} to a free port.`);
}

async function waitForHealth(baseUrl: string, child: ChildProcess, timeoutMs = 120_000): Promise<void> {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(`Server for ${baseUrl} exited before it became healthy.`);
    }
    try {
      const response = await fetch(`${baseUrl}/health`, { signal: AbortSignal.timeout(2_000) });
      if (response.ok) return;
    } catch {
      // Not listening yet.
    }
    await delay(400);
  }
  throw new Error(`${baseUrl}/health did not answer within ${timeoutMs}ms`);
}

async function main(): Promise<number> {
  const options = parseArgs(process.argv.slice(2));
  const upstream = await startMockUpstream();
  const catalog = buildConformanceCatalog(upstream.url);
  mkdirSync(dirname(CATALOG_PATH), { recursive: true });
  writeFileSync(CATALOG_PATH, catalog.text);

  let local: ChildProcess | null = null;
  let worker: ChildProcess | null = null;
  let failures = 0;

  try {
    if (options.targets.includes("local")) {
      if (!existsSync(".next/BUILD_ID")) {
        console.error("[conformance] no Next build found; run `npm run build` first.");
        return 2;
      }
      await requireFreePort(LOCAL_PORT, "CONFORMANCE_LOCAL_PORT");
      console.log(`[conformance] upstream ${upstream.url}; local server on :${LOCAL_PORT}`);
      local = spawnServer(
        process.execPath,
        ["node_modules/next/dist/bin/next", "start", "--port", String(LOCAL_PORT)],
        {
          ...process.env,
          NODE_ENV: "production",
          MODELROUTER_RUNTIME: "local",
          CATALOG_PATH,
          BENCH_DB_PATH: "memory",
          // Only the synthetic catalog: no models from local runtimes on this machine.
          LOCAL_DISCOVERY: "off",
          [catalog.keyEnv]: catalog.key,
        },
        "local",
      );
      const baseUrl = `http://127.0.0.1:${LOCAL_PORT}`;
      await waitForHealth(baseUrl, local);
      const checks = await runConformanceSuite({
        baseUrl: `${baseUrl}/api/v1`,
        modelId: catalog.modelId,
        providerId: catalog.providerId,
        apiKey: catalog.key,
        upstream,
      });
      const failed = report("local: ", checks);
      failures += failed;
      console.log(`[conformance] local ${checks.length - failed}/${checks.length} checks passed`);
    }

    if (options.targets.includes("worker")) {
      if (!existsSync(".open-next/worker.js")) {
        console.error("[conformance] no Worker build found; run `npm run build:worker` first.");
        return 2;
      }
      await requireFreePort(WORKER_PORT, "CONFORMANCE_WORKER_PORT");
      console.log(`[conformance] wrangler dev on :${WORKER_PORT}`);
      mkdirSync(dirname(WORKER_CATALOG_PATH), { recursive: true });
      writeFileSync(WORKER_CATALOG_PATH, catalog.text);
      worker = spawnServer(
        process.execPath,
        ["node_modules/wrangler/bin/wrangler.js", "dev", "--local", "--port", String(WORKER_PORT),
          "--persist-to", resolve(".wrangler/conformance/state"),
          "--var", `ADMIN_TOKEN:${CONFORMANCE_CLIENT_TOKEN}`,
          // Only the synthetic catalog: no Workers AI models from the deployment's account.
          "--var", "CLOUDFLARE_ACCOUNT_ID:",
          "--var", `MODELROUTER_CATALOG_ASSET:${WORKER_ASSET}`,
          "--var", `${catalog.keyEnv}:${catalog.key}`],
        { ...process.env, MODELROUTER_RUNTIME: "worker", WRANGLER_SEND_METRICS: "false",
          XDG_CONFIG_HOME: resolve(".wrangler/conformance/config") },
        "worker",
      );
      const baseUrl = `http://127.0.0.1:${WORKER_PORT}`;
      await waitForHealth(baseUrl, worker);

      const checks = await runConformanceSuite({
        baseUrl: `${baseUrl}/api/v1`,
        modelId: catalog.modelId,
        providerId: catalog.providerId,
        apiKey: catalog.key,
        upstream,
      });
      const failed = report("worker: ", checks);
      failures += failed;
      console.log(`[conformance] worker ${checks.length - failed}/${checks.length} checks passed`);

      await stop(worker);
      worker = null;
      const readAsset = (asset: string) => readFileSync(resolve(".open-next/assets", asset), "utf8");
      const checked = checkedAsset<CatalogSnapshot>(readAsset(WORKER_CATALOG_ASSETS.snapshot));
      if (!checked) throw new Error("The staged catalog is not marked as checked. Run `npm run build:worker`.");
      const staged = loadCatalogIndex(JSON.stringify(checked));
      worker = spawnServer(
        process.execPath,
        ["node_modules/wrangler/bin/wrangler.js", "dev", "--local", "--port", String(WORKER_PORT),
          "--persist-to", resolve(".wrangler/conformance/state")],
        { ...process.env, MODELROUTER_RUNTIME: "worker", WRANGLER_SEND_METRICS: "false",
          XDG_CONFIG_HOME: resolve(".wrangler/conformance/config") },
        "worker-catalog",
      );
      await waitForHealth(baseUrl, worker);
      const ids = new Set<string>();
      for (let offset = 0; offset < staged.counts.models; offset += 1_000) {
        const response = await fetch(`${baseUrl}/api/v1/models?output_modalities=all&limit=1000&offset=${offset}`, { signal: AbortSignal.timeout(15_000) });
        if (!response.ok) break;
        const { data } = await response.json() as { data?: Array<{ id: string }> };
        for (const entry of data ?? []) ids.add(entry.id);
      }
      const allStaged = ids.size === staged.counts.models && [...ids].every((id) => staged.getModel(id)?.id === id);
      failures += report("worker: ", [{
        name: "real build serves the staged researched model catalog", ok: Boolean(allStaged),
        detail: `${ids.size} models served, ${staged.counts.models} staged`,
      }]);
    }
  } finally {
    await stop(local);
    await stop(worker);
    await upstream.close();
    rmSync(CATALOG_PATH, { force: true });
    if (options.targets.includes("worker")) rmSync(WORKER_CATALOG_PATH, { force: true });
  }

  console.log(failures === 0 ? "[conformance] passed" : `[conformance] ${failures} check(s) failed`);
  return failures === 0 ? 0 : 1;
}

main()
  .then((code) => process.exit(code))
  .catch((error) => {
    console.error(`[conformance] ${(error as Error).message}`);
    process.exit(1);
  });
