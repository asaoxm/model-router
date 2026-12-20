"use client";

import Link from "next/link";
import { Badge, Button, Card, Skeleton } from "@/components/ui";
import { useSimulateRouting } from "@/lib/api/queries";
import type { SimulationResult } from "@/lib/api/schemas";
import { formatCost, formatLatency } from "@/lib/utils/format";

type Row = SimulationResult["presets"][number];

const DAYS = 7;

/** Change against what happened, in words a reader can act on. */
function change(row: Row, actual: Row): string | null {
  if (actual.costUsd <= 0) return null;
  const ratio = row.costUsd / actual.costUsd - 1;
  if (Math.abs(ratio) < 0.05) return "About the same cost";
  return `${Math.round(Math.abs(ratio) * 100)}% ${ratio < 0 ? "cheaper" : "more"}`;
}

function PresetRow({ row, actual }: { row: Row; actual?: Row }) {
  const top = row.topModels[0];
  const delta = actual ? change(row, actual) : null;
  return (
    <li className="flex min-h-12 flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2">
      <span className="w-32 type-body-medium text-on-surface">{row.label}</span>
      <span className="type-body-medium tabular-nums text-on-surface">{formatCost(row.costUsd)}</span>
      {delta ? <Badge tone={delta.endsWith("cheaper") ? "primary" : "neutral"}>{delta}</Badge> : null}
      <span className="type-label-medium text-on-surface-variant">
        {row.latencyMs === null ? "Latency not measured" : `About ${formatLatency(row.latencyMs)}`}
      </span>
      <span className="min-w-0 basis-full truncate type-label-medium text-on-surface-variant sm:flex-1 sm:basis-auto sm:text-right">
        {top ? `Mostly ${top.modelId}` : "No route"}
        {row.unroutable > 0 ? ` · ${row.unroutable} couldn't route` : ""}
      </span>
    </li>
  );
}

/**
 * Routing simulator: what recent requests would have cost under each preset.
 * Estimates only; no model is called.
 */
export function RoutingSimulator() {
  const simulate = useSimulateRouting();
  const data = simulate.data;

  return (
    <Card>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 id="simulator-heading" className="type-title-medium text-on-surface">Try presets on past requests</h2>
          <p className="mt-0.5 type-body-medium text-on-surface-variant">
            See what the last {DAYS} days of requests would have cost with each routing preset. No model is called.
          </p>
        </div>
        <Button variant="outlined" icon="replay" loading={simulate.isPending} onClick={() => simulate.mutate(DAYS)}>
          {data ? "Run again" : "Run simulation"}
        </Button>
      </div>

      {simulate.isPending && !data ? (
        <div className="mt-3 space-y-2">
          <Skeleton className="h-10" />
          <Skeleton className="h-10" />
        </div>
      ) : simulate.isError ? (
        <p className="mt-3 type-body-medium text-error">The simulation failed. {simulate.error.message}</p>
      ) : data && data.simulated === 0 ? (
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
          <p className="type-body-medium text-on-surface-variant">No recent requests to replay yet.</p>
          <Link href="/dashboard/playground">
            <Button variant="text" trailingIcon="arrow_forward">Open Playground</Button>
          </Link>
        </div>
      ) : data ? (
        <div className="mt-3 space-y-2" aria-labelledby="simulator-heading">
          <p className="type-label-large text-on-surface">
            {data.simulated} request{data.simulated === 1 ? "" : "s"} replayed
          </p>
          <ul className="divide-y divide-outline-variant rounded-xl border border-outline-variant">
            <PresetRow row={data.actual} />
            {data.presets.map((row) => (
              <PresetRow key={row.id} row={row} actual={data.actual} />
            ))}
          </ul>
          {data.notes.map((note) => (
            <p key={note} className="type-label-medium text-on-surface-variant">{note}</p>
          ))}
        </div>
      ) : null}
    </Card>
  );
}
