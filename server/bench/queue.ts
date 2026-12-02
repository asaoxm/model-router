import { QueueScheduler, type QueueBinding, type SchedulerEngine } from "./scheduler";

/**
 * Queue consumer glue, kept free of Cloudflare types so it can be unit tested.
 * One message drives one step; the scheduler re-sends the message while the run
 * is still running and finalizes off the request path.
 */

export interface BenchQueueMessage {
  runId: string;
}

const MAX_RUN_ID = 128;

/** A message body crosses the binding boundary, so shape is checked, not trusted. */
export function parseBenchQueueMessage(body: unknown): BenchQueueMessage | null {
  if (typeof body !== "object" || body === null) return null;
  const runId = (body as { runId?: unknown }).runId;
  if (typeof runId !== "string" || runId.length === 0 || runId.length > MAX_RUN_ID) return null;
  return { runId };
}

export interface BenchQueueBatchResult {
  handled: number;
  skipped: number;
  failed: number;
}

/**
 * Consume a batch of `{ runId }` messages. Malformed messages are skipped so
 * they stop redelivering; failed steps are reported so the caller can ask
 * Queues to retry the batch.
 */
export async function consumeBenchQueueBatch(input: {
  engine: SchedulerEngine;
  queue: QueueBinding;
  messages: ReadonlyArray<{ body: unknown }>;
  onError?: (runId: string, error: unknown) => void;
}): Promise<BenchQueueBatchResult> {
  const stats: BenchQueueBatchResult = { handled: 0, skipped: 0, failed: 0 };
  const scheduler = new QueueScheduler(input.engine, input.queue, {
    onError: (runId, error) => {
      stats.failed += 1;
      input.onError?.(runId, error);
    },
  });

  for (const message of input.messages) {
    const parsed = parseBenchQueueMessage(message.body);
    if (!parsed) {
      stats.skipped += 1;
      continue;
    }
    await scheduler.handle(parsed);
    stats.handled += 1;
  }

  return stats;
}
