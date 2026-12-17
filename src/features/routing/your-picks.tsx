"use client";

import Link from "next/link";
import { Badge, Button, Card, Skeleton } from "@/components/ui";
import { useLabelSummary } from "@/lib/api/queries";
import type { LabelSummary } from "@/lib/api/schemas";

type Row = LabelSummary["rows"][number];

const percent = (value: number) => `${Math.round(value * 100)}%`;

function groupByTask(rows: readonly Row[]): Array<[string, Row[]]> {
  const groups = new Map<string, Row[]>();
  for (const row of rows) groups.set(row.task, [...(groups.get(row.task) ?? []), row]);
  return [...groups];
}

/**
 * What the user's Compare top 3 picks have taught Smart static routing, by
 * task. The ranges are honest: a few picks give a wide range.
 */
export function YourPicks() {
  const summary = useLabelSummary();

  return (
    <Card>
      <h2 id="your-picks-heading" className="type-title-medium text-on-surface">Your picks</h2>
      <p className="mt-0.5 type-body-medium text-on-surface-variant">
        When you mark the best answer in Playground&apos;s Compare top 3, Smart static routing learns which models you prefer for
        each kind of prompt.
      </p>

      {summary.isLoading ? (
        <div className="mt-3 space-y-2">
          <Skeleton className="h-10" />
          <Skeleton className="h-10" />
        </div>
      ) : summary.isError ? (
        <p className="mt-3 type-body-medium text-error">Couldn&apos;t load your picks. Reload the page to try again.</p>
      ) : !summary.data || summary.data.rows.length === 0 ? (
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
          <p className="type-body-medium text-on-surface-variant">Compare models in Playground and pick the best answer to start.</p>
          <Link href="/dashboard/playground">
            <Button variant="text" trailingIcon="arrow_forward">Open Playground</Button>
          </Link>
        </div>
      ) : (
        <div className="mt-3 space-y-4" aria-labelledby="your-picks-heading">
          {groupByTask(summary.data.rows).map(([task, rows]) => (
            <section key={task} aria-label={`${task} picks`}>
              <h3 className="type-label-large text-on-surface">{task}</h3>
              <ul className="mt-1 divide-y divide-outline-variant rounded-xl border border-outline-variant">
                {rows.map((row) => (
                  <li key={row.modelId} className="flex min-h-12 flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2">
                    <span className="min-w-0 flex-1 truncate type-body-medium text-on-surface">{row.modelId}</span>
                    <span className="type-body-medium text-on-surface-variant">
                      Picked {row.wins} of {row.comparisons}
                    </span>
                    <span className="type-label-medium text-on-surface-variant">
                      Likely win rate {percent(row.low)}–{percent(row.high)}
                    </span>
                    {row.active ? (
                      <Badge tone="primary">Shapes ranking</Badge>
                    ) : (
                      <Badge tone="neutral">
                        {summary.data.minComparisons - row.comparisons} more to count
                      </Badge>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          ))}
          <p className="type-label-medium text-on-surface-variant">
            Picks count once a model has been compared {summary.data.minComparisons} times for a task. Their weight is a fixed
            setting, not fitted to data.
          </p>
        </div>
      )}
    </Card>
  );
}
