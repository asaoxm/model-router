"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { Badge, Button, Card, DataList, EmptyState, Skeleton, type Column } from "@/components/ui";
import { ErrorState } from "@/components/error-state";
import { PageHeader } from "@/components/page-header";
import { useBenchRuns } from "@/lib/api/queries";
import type { BenchRun } from "@/lib/api/schemas";
import { formatCost, formatNumber, formatRelativeTime } from "@/lib/utils/format";
import { candidateLabel, formatPicoUsd, STATUS_LABEL, STATUS_TONE } from "./shared";

export function BenchmarksView() {
  const router = useRouter();
  const runs = useBenchRuns();

  const columns: Column<BenchRun>[] = [
    {
      key: "suite",
      header: "Benchmark",
      width: "flex-[2]",
      cell: (run) => (
        <div className="min-w-0">
          <p className="truncate type-body-medium text-on-surface">{run.suiteName}</p>
          <p className="truncate type-label-medium text-on-surface-variant">
            {run.config.candidates.map(candidateLabel).join(" · ")}
          </p>
        </div>
      ),
    },
    {
      key: "status",
      header: "Status",
      width: "w-28",
      cell: (run) => <Badge tone={STATUS_TONE[run.status]}>{STATUS_LABEL[run.status]}</Badge>,
    },
    {
      key: "tasks",
      header: "Tasks",
      width: "w-20",
      align: "end",
      hideBelow: "sm",
      cell: (run) => <span className="type-body-medium tabular-nums text-on-surface-variant">{formatNumber(run.summary?.tasks ?? run.config.taskLimit ?? 0)}</span>,
    },
    {
      key: "spend",
      header: "Spend",
      width: "w-24",
      align: "end",
      cell: (run) => <span className="type-body-medium tabular-nums text-on-surface">{formatPicoUsd(run.spendPico)}</span>,
    },
    {
      key: "budget",
      header: "Limit",
      width: "w-24",
      align: "end",
      hideBelow: "md",
      cell: (run) => <span className="type-body-medium tabular-nums text-on-surface-variant">{formatCost(run.config.budgetUsd)}</span>,
    },
    {
      key: "started",
      header: "Started",
      width: "w-24",
      align: "end",
      hideBelow: "sm",
      cell: (run) => (
        <span className="type-label-medium text-on-surface-variant">
          {formatRelativeTime(run.startedAt ?? run.createdAt)}
        </span>
      ),
    },
  ];

  return (
    <div>
      <PageHeader
        description="Compare models and routing styles on the same tasks, with a fixed spending limit."
        actions={
          <>
            <Link href="/dashboard/benchmarks/claims">
              <Button variant="text" icon="fact_check">
                Do the claims hold?
              </Button>
            </Link>
            <Link href="/dashboard/benchmarks/new">
              <Button icon="add">New benchmark</Button>
            </Link>
          </>
        }
      />

      {runs.isError ? (
        <ErrorState error={runs.error} onRetry={() => void runs.refetch()} title="Couldn't load benchmarks" />
      ) : runs.isLoading ? (
        <div className="space-y-2">
          {[0, 1, 2].map((row) => (
            <Skeleton key={row} className="h-16" />
          ))}
        </div>
      ) : (runs.data ?? []).length === 0 ? (
        <Card variant="outlined">
          <EmptyState
            icon="science"
            title="No benchmarks yet"
            description="Run the same task set across two models to see quality, cost and speed side by side."
            action={
              <Link href="/dashboard/benchmarks/new">
                <Button icon="add">New benchmark</Button>
              </Link>
            }
          />
        </Card>
      ) : (
        <div className="rounded-card border border-outline-variant bg-surface-container-lowest">
          <DataList
            label="Benchmarks"
            rows={runs.data ?? []}
            columns={columns}
            getRowKey={(run) => run.id}
            rowLabel={(run) => `${run.suiteName}, ${STATUS_LABEL[run.status]}`}
            onRowClick={(run) => router.push(`/dashboard/benchmarks/${run.id}`)}
            estimateSize={64}
            className="h-[calc(100dvh-300px)] min-h-[320px]"
          />
        </div>
      )}

      <p className="mt-3 type-label-medium text-on-surface-variant">
        Estimates use catalog prices. A run cannot start without a spending limit, and its model comparisons pin the
        provider so the serving stack cannot change mid-run.
      </p>
    </div>
  );
}
