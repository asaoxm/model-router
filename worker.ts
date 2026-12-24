/**
 * Custom Worker entry: answers API requests directly, passes the rest to the fetch
 * handler OpenNext generates, and adds the benchmark Queues consumer. Wrangler
 * points `main` here, because the generated `.open-next/worker.js` only exports `fetch`.
 *
 * `.open-next/worker.js` exists only after `opennextjs-cloudflare build`.
 */
import { consumeBenchQueueBatch } from "./server/bench/queue";
import { isDirectRequest, withSecurityHeaders } from "./server/gateway/worker-direct";
import { getRuntime } from "./server/runtime";
import { isSearchIndexingAllowed, STRICT_NOINDEX_DIRECTIVE } from "./src/lib/site-visibility";

// @ts-ignore `.open-next/worker.js` is generated at build time (see wrangler.jsonc).
import { default as handler } from "./.open-next/worker.js";

interface BenchQueueEnv {
  /** Queues producer binding declared in wrangler.jsonc. */
  BENCH_QUEUE?: { send(body: { runId: string }): Promise<void> };
  DB?: unknown;
  ASSETS?: unknown;
}

interface BenchQueueBatch {
  queue: string;
  messages: ReadonlyArray<{ body: unknown }>;
}

const worker = {
  async fetch(request: Request, env: BenchQueueEnv, ctx: unknown): Promise<Response> {
    if (!isDirectRequest(request.method, new URL(request.url).pathname)) return handler.fetch(request, env, ctx);
    process.env.MODELROUTER_RUNTIME ??= "worker";
    const runtime = getRuntime({ ...env });
    await runtime.ready;
    return withSecurityHeaders(await runtime.app.fetch(request), isSearchIndexingAllowed() ? "index, follow" : STRICT_NOINDEX_DIRECTIVE);
  },

  async queue(batch: BenchQueueBatch, env: BenchQueueEnv): Promise<void> {
    const queue = env.BENCH_QUEUE;
    if (!queue) {
      // Without a binding the console still drives runs through `/step`, so ack
      // instead of retrying a message nothing can act on.
      console.warn(`[bench] ${batch.queue} message received without BENCH_QUEUE; acking.`);
      return;
    }

    // A queue invocation has no Next request context; pin the runtime so it does
    // not fall back to the local SQLite path, and hand it the bindings directly.
    process.env.MODELROUTER_RUNTIME ??= "worker";
    const runtime = getRuntime({ ...env, BENCH_QUEUE: queue });

    await runtime.ready;
    const result = await consumeBenchQueueBatch({
      engine: runtime.engine,
      queue,
      messages: batch.messages,
      onError: (runId, error) => {
        console.error(`[bench] queue step for ${runId} failed: ${(error as Error).message}`);
      },
    });

    if (result.failed > 0) {
      // Throwing asks Queues to redeliver the batch; `max_retries` caps the loop.
      throw new Error(`${result.failed} benchmark queue message(s) failed.`);
    }
  },
};

export default worker;
