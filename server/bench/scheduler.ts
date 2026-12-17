import type { BenchRun } from "./core/schemas";
import type { StepResult } from "./engine/engine";

/**
 * Scheduler port for benchmark runs. The engine only steps and finalizes; a
 * driver decides when. This keeps the Workers request path out of the
 * statistics path and gives local installs a way to run without a browser tab.
 */

export interface SchedulerEngine {
  runStep(runId: string): Promise<StepResult>;
  finalize(runId: string): Promise<BenchRun>;
}

export interface Scheduler {
  readonly kind: SchedulerKind;
  /** Ask the driver to make progress on a run. Idempotent. */
  kick(runId: string): Promise<void>;
  /** Wait for queued work to settle (local and tests). */
  drain(): Promise<void>;
  stop(): Promise<void>;
}

export type SchedulerKind = "in-process" | "client-driven" | "queue";

/** Minimal Queues binding surface, so a test can stub it. */
export interface QueueBinding {
  send(body: { runId: string }): Promise<void>;
}

/**
 * Local and CLI driver: loops steps in the background until the run stops.
 * Each completed step is finalized off the request path by the same loop.
 */
export class InProcessScheduler implements Scheduler {
  readonly kind = "in-process" as const;
  private readonly running = new Set<Promise<void>>();
  private stopped = false;

  constructor(
    private readonly engine: SchedulerEngine,
    private readonly options: {
      /** Hard stop for a misbehaving run; a normal run ends before this. */
      maxSteps?: number;
      onError?: (runId: string, error: unknown) => void;
    } = {},
  ) {}

  async kick(runId: string): Promise<void> {
    if (this.stopped) return;
    let task: Promise<void>;
    task = this.loop(runId).finally(() => this.running.delete(task));
    this.running.add(task);
    await Promise.resolve();
  }

  async drain(): Promise<void> {
    while (this.running.size > 0) await Promise.all([...this.running]);
  }

  async stop(): Promise<void> {
    this.stopped = true;
    await this.drain();
  }

  private async loop(runId: string): Promise<void> {
    const maxSteps = this.options.maxSteps ?? 10_000;
    for (let step = 0; step < maxSteps && !this.stopped; step++) {
      let result: StepResult;
      try {
        result = await this.engine.runStep(runId);
      } catch (error) {
        this.options.onError?.(runId, error);
        return;
      }
      if (result.needsFinalize) {
        try {
          // A chunked finalize keeps the run finalizing; drain the chunks here
          // so the local driver still finishes in one background loop.
          let run = await this.engine.finalize(runId);
          for (let chunk = 0; chunk < 1_000 && run.status === "finalizing"; chunk++) {
            run = await this.engine.finalize(runId);
          }
        } catch (error) {
          this.options.onError?.(runId, error);
        }
        return;
      }
      if (result.status !== "running") return;
    }
  }
}

/**
 * Queue driver: one message per step. The queue consumer finalizes, so no
 * request handler ever runs the bootstrap resampling. When the binding is
 * missing the factory below falls back to ClientDriven.
 */
export class QueueScheduler implements Scheduler {
  readonly kind = "queue" as const;

  constructor(
    private readonly engine: SchedulerEngine,
    private readonly queue: QueueBinding,
    private readonly options: { onError?: (runId: string, error: unknown) => void } = {},
  ) {}

  async kick(runId: string): Promise<void> {
    await this.queue.send({ runId });
  }

  /** Called by the Worker's queue handler for each message. */
  async handle(message: { runId: string }): Promise<void> {
    try {
      const result = await this.engine.runStep(message.runId);
      if (result.needsFinalize) {
        const run = await this.engine.finalize(message.runId);
        // A chunked finalize (large head-to-head suites) stays finalizing; the
        // next message asks for the next chunk instead of re-running the step.
        if (run.status === "finalizing") await this.queue.send(message);
        return;
      }
      if (result.status === "running") await this.queue.send(message);
    } catch (error) {
      this.options.onError?.(message.runId, error);
    }
  }

  async drain(): Promise<void> {}

  async stop(): Promise<void> {}
}

/** The default on Workers: the console keeps the tab open and calls `/step`. */
export class ClientDrivenScheduler implements Scheduler {
  readonly kind = "client-driven" as const;
  async kick(): Promise<void> {}
  async drain(): Promise<void> {}
  async stop(): Promise<void> {}
}

/**
 * Pick the driver from the runtime and available bindings. Queue support is
 * optional on Workers; without a binding the client keeps stepping, which is
 * the documented fallback.
 */
export function createScheduler(input: {
  engine: SchedulerEngine;
  runtime: "local" | "worker";
  queue?: QueueBinding | null;
  maxSteps?: number;
  onError?: (runId: string, error: unknown) => void;
}): Scheduler {
  if (input.runtime === "local") {
    return new InProcessScheduler(input.engine, {
      ...(input.maxSteps !== undefined ? { maxSteps: input.maxSteps } : {}),
      ...(input.onError ? { onError: input.onError } : {}),
    });
  }
  if (input.queue) {
    return new QueueScheduler(input.engine, input.queue, {
      ...(input.onError ? { onError: input.onError } : {}),
    });
  }
  return new ClientDrivenScheduler();
}
