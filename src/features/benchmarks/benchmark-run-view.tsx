"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  Badge,
  Button,
  Card,
  Chip,
  DataList,
  EmptyState,
  Icon,
  Select,
  Skeleton,
  Tabs,
  TabsContent,
  TextField,
  TabsList,
  TabsTrigger,
  useSnackbar,
  type Column,
  type Tone,
} from "@/components/ui";
import { ErrorState } from "@/components/error-state";
import { PageHeader } from "@/components/page-header";
import {
  useBenchCascade,
  useBenchCompare,
  useBenchControl,
  useBenchExport,
  useBenchItems,
  useBenchReport,
  useBenchRun,
  useBenchWinner,
  useCloneBenchRun,
  useCreateDriftSchedule,
  useCreateWinnerRule,
  useDeleteDriftSchedule,
  useDeleteWinnerRule,
  useDrift,
  useStepBenchRun,
  useWinnerRules,
} from "@/lib/api/queries";
import type {
  BenchCandidate,
  BenchCandidateSummary,
  BenchItem,
  BenchPairwise,
  BenchRun,
  BenchRunStatus,
} from "@/lib/api/schemas";
import { ROUTING_TASK_TYPES } from "@/lib/api/schemas";
import { formatCost, formatDate, formatLatency, formatNumber, formatPercent, formatTime } from "@/lib/utils/format";
import { candidateKey, candidateLabel, formatPicoUsd, STATUS_LABEL, STATUS_TONE } from "./shared";
import { LOCAL_MODEL_PREFIX } from "@/lib/api/chat";

const STATE_TONE: Record<BenchItem["state"], Tone> = {
  pending: "neutral",
  leased: "primary",
  done: "success",
  failed: "error",
  skipped: "warning",
};

export function BenchmarkRunView({ id }: { id: string }) {
  const router = useRouter();
  const { show } = useSnackbar();
  const detail = useBenchRun(id);

  const status = detail.data?.run.status ?? "ready";
  const run = detail.data?.run;
  const counts = detail.data?.counts;
  const progress = detail.data?.progressPct ?? 0;
  // With a queue consumer the tab must not drive the run: the consumer steps and
  // finalizes, and this view just polls for progress.
  const queueDriven = detail.data?.driver === "queue";

  const { mutate: stepNow } = useStepBenchRun(id);
  const stepRef = useRef(false);
  useEffect(() => {
    if (status !== "running" || queueDriven) return;
    const timer = window.setInterval(() => {
      if (stepRef.current) return;
      stepRef.current = true;
      stepNow(undefined, { onSettled: () => (stepRef.current = false) });
    }, 1_200);
    return () => window.clearInterval(timer);
  }, [status, queueDriven, stepNow]);

  const { mutate: finalizeNow } = useBenchControl(id, "finalize");
  const finalizeRef = useRef(false);
  useEffect(() => {
    if (status !== "finalizing" || queueDriven) return;
    // Finalization is chunked for large head-to-head suites, so keep asking
    // until the run completes instead of calling it once.
    const timer = window.setInterval(() => {
      if (finalizeRef.current) return;
      finalizeRef.current = true;
      finalizeNow(undefined, { onSettled: () => (finalizeRef.current = false) });
    }, 1_500);
    return () => window.clearInterval(timer);
  }, [status, queueDriven, finalizeNow]);

  const { mutate: start, isPending: starting } = useBenchControl(id, "start");
  const { mutate: pause, isPending: pausing } = useBenchControl(id, "pause");
  const { mutate: resume, isPending: resuming } = useBenchControl(id, "resume");
  const { mutate: cancel, isPending: cancelling } = useBenchControl(id, "cancel");
  const { mutate: clone, isPending: cloning } = useCloneBenchRun(id);

  const cloneRun = () =>
    clone(undefined, {
      onSuccess: (next) => router.push(`/dashboard/benchmarks/${next.id}`),
      onError: (error) => show({ message: error.message }),
    });

  if (detail.isError && !detail.data) {
    return <ErrorState error={detail.error} onRetry={() => void detail.refetch()} title="Couldn't load this benchmark" />;
  }

  if (!run || !counts) {
    return (
      <div className="space-y-3">
        <Skeleton className="h-8 w-56" />
        <Skeleton className="h-24" />
        <Skeleton className="h-72" />
      </div>
    );
  }

  const terminal = status === "completed" || status === "cancelled" || status === "failed";
  const candidates = run.config.candidates;

  return (
    <div>
      <PageHeader
        description={`${run.suiteName} · ${candidates.length} candidates · run ${run.id}`}
        actions={
          <>
            {status === "ready" ? (
              <Button icon="play_arrow" loading={starting} onClick={() => start(undefined)}>
                Start
              </Button>
            ) : null}
            {status === "running" ? (
              <Button variant="tonal" icon="pause" loading={pausing} onClick={() => pause(undefined)}>
                Pause
              </Button>
            ) : null}
            {status === "paused" ? (
              <Button icon="play_arrow" loading={resuming} onClick={() => resume(undefined)}>
                Resume
              </Button>
            ) : null}
            {terminal ? (
              <Button icon="replay" loading={cloning} onClick={cloneRun}>
                Run again
              </Button>
            ) : (
              <Button variant="text" icon="content_copy" loading={cloning} onClick={cloneRun}>
                Clone
              </Button>
            )}
            {!terminal ? (
              <Button variant="text" icon="stop_circle" className="text-error" loading={cancelling} onClick={() => cancel(undefined)}>
                Cancel
              </Button>
            ) : null}
            <Link href="/dashboard/benchmarks">
              <Button variant="text" icon="arrow_back">
                All benchmarks
              </Button>
            </Link>
          </>
        }
      />

      <Card variant="outlined" className="mb-4">
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone={STATUS_TONE[status]}>{STATUS_LABEL[status]}</Badge>
          <span className="type-body-medium text-on-surface">{run.suiteName}</span>
          {run.stoppedAtBudget ? <Badge tone="warning">Stopped at the spending limit</Badge> : null}
          {run.summary?.lowSample ? <Badge tone="warning">Low sample</Badge> : null}
          {queueDriven && !terminal ? <Badge tone="neutral">Queue-driven</Badge> : null}
          <span className="ml-auto type-body-medium tabular-nums text-on-surface">
            {formatPicoUsd(run.spendPico)} <span className="text-on-surface-variant">of {formatCost(run.config.budgetUsd)}</span>
          </span>
        </div>

        <div className="mt-3">
          <div
            className="h-2 overflow-hidden rounded-pill bg-surface-container-highest"
            role="progressbar"
            aria-label="Benchmark progress"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={progress}
          >
            <div className="h-full rounded-pill bg-primary transition-[width] duration-500" style={{ width: `${progress}%` }} />
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 type-label-medium text-on-surface-variant">
            <span>{formatPercent(progress / 100)} complete</span>
            <span>{formatNumber(counts.done)} done</span>
            <span>{formatNumber(counts.failed)} failed</span>
            <span>{formatNumber(counts.skipped)} skipped</span>
            <span>{formatNumber(counts.pending + counts.leased)} pending</span>
          </div>
        </div>

        {run.error ? (
          <p role="alert" className="mt-3 rounded-field bg-error-container px-3 py-2 type-body-medium text-on-error-container">
            {run.error}
          </p>
        ) : null}
      </Card>

      <Tabs defaultValue="overview">
        <TabsList>
          <TabsTrigger value="overview">Overview</TabsTrigger>
          <TabsTrigger value="tasks">Tasks</TabsTrigger>
          <TabsTrigger value="setup">Setup</TabsTrigger>
        </TabsList>

        <TabsContent value="overview">
          <OverviewTab id={id} run={run} status={status} />
        </TabsContent>
        <TabsContent value="tasks">
          <TasksTab id={id} candidates={candidates} />
        </TabsContent>
        <TabsContent value="setup">
          <SetupTab id={id} run={run} />
        </TabsContent>
      </Tabs>
    </div>
  );
}

/**
 * Head-to-head verdict for a pairwise run. "Clearly better" is only used when
 * the exact sign test is under 0.05; otherwise the copy says there is no clear
 * difference, the same rule the pass/fail comparison follows.
 */
function HeadToHead({ pairwise }: { pairwise: BenchPairwise }) {
  const clear = pairwise.pValue < 0.05 && pairwise.firstWins !== pairwise.secondWins;
  const winner = pairwise.firstWins > pairwise.secondWins ? pairwise.first : pairwise.second;
  const loser = winner.key === pairwise.first.key ? pairwise.second : pairwise.first;
  const sentence = clear
    ? `${winner.label} was clearly better: ${formatNumber(Math.max(pairwise.firstWins, pairwise.secondWins))} tasks won to ${formatNumber(Math.min(pairwise.firstWins, pairwise.secondWins))}.`
    : `No clear difference between ${pairwise.first.label} and ${pairwise.second.label} across ${formatNumber(pairwise.judged)} judged tasks.`;

  return (
    <Card variant="outlined">
      <div className="flex flex-wrap items-center gap-2">
        <Icon name="compare_arrows" size={20} className="text-primary" />
        <h2 className="type-title-medium text-on-surface">Head-to-head</h2>
        <Badge tone={clear ? "success" : "neutral"}>{clear ? "Clear difference" : "No clear difference"}</Badge>
        <span className="type-label-medium text-on-surface-variant">
          {formatNumber(pairwise.judged)} judged tasks
        </span>
      </div>
      <p className="mt-2 type-body-large text-on-surface">{sentence}</p>
      <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
        {[pairwise.first, pairwise.second].map((candidate) => {
          const wins = candidate.key === pairwise.first.key ? pairwise.firstWins : pairwise.secondWins;
          return (
            <div key={candidate.key}>
              <p className="type-label-medium text-on-surface-variant">{candidate.label}</p>
              <p className="type-title-medium tabular-nums text-on-surface">{formatNumber(wins)} wins</p>
            </div>
          );
        })}
        <div>
          <p className="type-label-medium text-on-surface-variant">Ties</p>
          <p className="type-title-medium tabular-nums text-on-surface">{formatNumber(pairwise.ties)}</p>
        </div>
        <div>
          <p className="type-label-medium text-on-surface-variant">Adjusted p-value</p>
          <p className="type-title-medium tabular-nums text-on-surface">{pairwise.pValue.toFixed(3)}</p>
        </div>
      </div>
      <p className="mt-3 type-label-medium text-on-surface-variant">
        An AI grader picked a winner in both presentation orders; a split decision counts as a tie.
        {pairwise.errors > 0 ? ` ${formatNumber(pairwise.errors)} tasks could not be judged.` : ""}
        {pairwise.skipped > 0
          ? ` ${formatNumber(pairwise.skipped)} tasks were not judged because the spending limit was reached.`
          : ""}
        {clear ? "" : ` Neither model is claimed to beat ${loser.label} here.`}
      </p>
    </Card>
  );
}

function OverviewTab({ id, run, status }: { id: string; run: BenchRun; status: BenchRunStatus }) {
  const summary = run.summary;

  const ranked = useMemo(
    () =>
      summary
        ? [...summary.candidates].sort((a, b) => {
            const aScore = a.score ?? -1;
            const bScore = b.score ?? -1;
            if (bScore !== aScore) return bScore - aScore;
            return a.costPer1kTasksPico - b.costPer1kTasksPico;
          })
        : [],
    [summary],
  );

  const columns: Column<BenchCandidateSummary>[] = [
    {
      key: "candidate",
      header: "Candidate",
      width: "flex-[2]",
      cell: (candidate) => (
        <div className="min-w-0">
          <p className="truncate type-body-medium text-on-surface">{candidate.label}</p>
          <p className="truncate type-label-medium text-on-surface-variant">
            {candidate.candidateKey}
            {candidate.bestValue ? " · best value" : ""}
          </p>
        </div>
      ),
    },
    {
      key: "score",
      header: "Score",
      width: "w-20",
      align: "end",
      cell: (candidate) => (
        <span className="type-body-medium tabular-nums text-on-surface">
          {candidate.score === null ? "—" : formatPercent(candidate.score)}
        </span>
      ),
    },
    {
      key: "pass",
      header: "Pass rate",
      width: "w-24",
      align: "end",
      hideBelow: "sm",
      cell: (candidate) => (
        <span className="type-body-medium tabular-nums text-on-surface-variant">
          {candidate.passRate === null ? "—" : formatPercent(candidate.passRate)}
        </span>
      ),
    },
    {
      key: "cost",
      header: "Cost / 1k",
      width: "w-28",
      align: "end",
      cell: (candidate) => (
        <span className="type-body-medium tabular-nums text-on-surface">{formatPicoUsd(candidate.costPer1kTasksPico)}</span>
      ),
    },
    {
      key: "latency",
      header: "Latency",
      width: "w-24",
      align: "end",
      hideBelow: "md",
      cell: (candidate) => (
        <span className="type-body-medium tabular-nums text-on-surface-variant">
          {candidate.totalMedianMs === null ? "—" : formatLatency(candidate.totalMedianMs)}
        </span>
      ),
    },
    {
      key: "errors",
      header: "Errors",
      width: "w-20",
      align: "end",
      hideBelow: "sm",
      cell: (candidate) => (
        <span className="type-body-medium tabular-nums text-on-surface-variant">{formatPercent(candidate.errorRate)}</span>
      ),
    },
  ];

  const scored = ranked.filter((candidate) => candidate.score !== null);
  const first = scored[0]?.candidateKey ?? "";
  const second = scored[1]?.candidateKey ?? "";
  const comparison = useBenchCompare(id, first, second, Boolean(first && second));

  const router = summary?.candidates.find((candidate) => candidate.candidateKey.startsWith("router:"));
  const baseline = summary?.candidates
    .filter((candidate) => candidate.candidateKey.startsWith("model:"))
    .sort((a, b) => b.costPer1kTasksPico - a.costPer1kTasksPico)[0];
  const report = useBenchReport(id, router?.candidateKey ?? "", baseline?.candidateKey ?? "", Boolean(router && baseline));
  const modelKeys = (summary?.candidates ?? []).filter((candidate) => candidate.candidateKey.startsWith("model:"));
  const cascade = useBenchCascade(id, Boolean(summary) && modelKeys.length >= 2);
  const candidateLabel = (key: string) => summary?.candidates.find((candidate) => candidate.candidateKey === key)?.label ?? key;

  const points = (summary?.candidates ?? [])
    .filter((candidate) => candidate.score !== null)
    .map((candidate) => ({
      id: candidate.candidateKey,
      label: candidate.label,
      score: candidate.score!,
      costPico: candidate.costPer1kTasksPico,
      low: candidate.scoreCI?.low ?? null,
      high: candidate.scoreCI?.high ?? null,
    }));

  if (!summary) {
    return (
      <Card variant="outlined">
        <EmptyState
          icon="hourglass_empty"
          title={status === "running" ? "Collecting results" : "No results yet"}
          description={
            status === "running"
              ? "Scores, costs and the paired comparison appear here as tasks finish."
              : "Start the run to collect results. The summary is written when the run finishes."
          }
        />
      </Card>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone="neutral">{formatNumber(summary.tasks)} tasks</Badge>
        <Badge tone="neutral">{formatNumber(summary.items)} requests</Badge>
        <Badge tone="neutral">Energy estimate</Badge>
        {summary.stoppedAtBudget ? <Badge tone="warning">Stopped at the spending limit</Badge> : null}
      </div>
      <p className="type-body-medium text-on-surface-variant">{summary.sampleNote}</p>

      <div className="rounded-card border border-outline-variant bg-surface-container-lowest">
        <DataList
          label="Leaderboard"
          rows={ranked}
          columns={columns}
          getRowKey={(candidate) => candidate.candidateKey}
          rowLabel={(candidate) => `${candidate.label}, score ${candidate.score === null ? "none" : formatPercent(candidate.score)}`}
          estimateSize={64}
          className="h-[320px]"
        />
      </div>

      {status === "completed" && ranked.length > 1 && ranked[0]?.candidateKey.startsWith("model:") ? (
        <UseForRouting runId={id} winner={ranked[0]} />
      ) : null}

      {status === "completed" ? <ScheduledReruns runId={id} /> : null}

      {summary.pairwise ? <HeadToHead pairwise={summary.pairwise} /> : null}

      {!summary.pairwise && comparison.data ? (
        <Card variant="outlined">
          <div className="flex flex-wrap items-center gap-2">
            <Icon name="compare_arrows" size={20} className="text-primary" />
            <h2 className="type-title-medium text-on-surface">Paired comparison</h2>
            <Badge tone={comparison.data.clear ? "success" : "neutral"}>
              {comparison.data.clear ? "Clear difference" : "No clear difference"}
            </Badge>
            <span className="type-label-medium text-on-surface-variant">
              {formatNumber(comparison.data.tasks)} paired tasks
            </span>
          </div>
          <p className="mt-2 type-body-large text-on-surface">{comparison.data.sentence}</p>
          <p className="mt-1 type-label-medium text-on-surface-variant">
            Adjusted p-value {comparison.data.adjustedPValue.toFixed(3)} · discordant pairs{" "}
            {formatNumber(comparison.data.discordant.aOnly)} / {formatNumber(comparison.data.discordant.bOnly)}
          </p>
        </Card>
      ) : null}

      {cascade.data ? (
        <Card variant="outlined">
          <div className="flex flex-wrap items-center gap-2">
            <Icon name="stairs" size={20} className="text-primary" />
            <h2 className="type-title-medium text-on-surface">Cheap first, then escalate</h2>
            <Badge tone="neutral">Replay, no extra cost</Badge>
          </div>
          <p className="mt-2 type-body-large text-on-surface">{cascade.data.text}</p>
          <dl className="mt-3 grid gap-3 sm:grid-cols-3">
            <ReportMetric label="Cascade passed" value={`${formatNumber(cascade.data.cascade.passes)} / ${formatNumber(cascade.data.pairedTasks)}`} />
            <ReportMetric label="Escalated" value={formatPercent(cascade.data.pairedTasks ? cascade.data.escalated / cascade.data.pairedTasks : 0)} />
            <ReportMetric
              label="Cost vs strong model"
              value={cascade.data.strongOnly.costPico > 0 ? formatPercent(cascade.data.cascade.costPico / cascade.data.strongOnly.costPico) : "—"}
            />
          </dl>
          <p className="mt-2 type-label-medium text-on-surface-variant">
            {candidateLabel(cascade.data.cheap)} answers first. Its answer is kept when it is complete and has the task&apos;s format (a
            number, a choice letter, valid JSON); the check never sees the answer key. Otherwise{" "}
            {candidateLabel(cascade.data.strong)}&apos;s stored answer is used.
          </p>
        </Card>
      ) : null}

      {points.length > 0 ? (
        <Card variant="outlined">
          <div className="flex flex-wrap items-center gap-2">
            <Icon name="scatter_plot" size={20} className="text-primary" />
            <h2 className="type-title-medium text-on-surface">Quality vs cost</h2>
          </div>
          <p className="mt-1 type-body-medium text-on-surface-variant">
            Higher is better and further left is cheaper. Cost is per 1,000 completed tasks. Lines show the likely
            range of each score; the outlined models are worth considering, since no other is both better and cheaper.
          </p>
          <BenchScatter points={points} />
          <p className="mt-2 type-label-medium text-on-surface-variant">
            Worth considering: {paretoFront(points).map((point) => point.label).join(", ")}.
          </p>
        </Card>
      ) : null}

      {report.data ? (
        <Card variant="outlined">
          <div className="flex flex-wrap items-center gap-2">
            <Icon name="route" size={20} className="text-primary" />
            <h2 className="type-title-medium text-on-surface">Routing report</h2>
            <Badge tone="primary">{report.data.routerKey}</Badge>
            <span className="type-label-medium text-on-surface-variant">baseline {report.data.baselineKey}</span>
          </div>
          {report.data.headline ? <p className="mt-2 type-body-large text-on-surface">{report.data.headline}</p> : null}
          <dl className="mt-3 grid gap-3 sm:grid-cols-3">
            <ReportMetric label="Quality retained" value={report.data.qualityRetained === null ? "—" : formatPercent(report.data.qualityRetained)} />
            <ReportMetric label="Cost saved" value={report.data.costSaved === null ? "—" : formatPercent(report.data.costSaved)} />
            <ReportMetric label="Routing accuracy" value={report.data.routingAccuracy === null ? "—" : formatPercent(report.data.routingAccuracy)} />
          </dl>
          <p className="mt-2 type-label-medium text-on-surface-variant">{report.data.note}</p>
        </Card>
      ) : null}

      <Card variant="outlined">
        <div className="flex flex-wrap items-center gap-2">
          <Icon name="bolt" size={20} className="text-on-surface-variant" />
          <h2 className="type-title-medium text-on-surface">Energy</h2>
          <Badge tone="neutral">Estimate</Badge>
        </div>
        <p className="mt-1 type-body-medium text-on-surface-variant">{summary.energy.caveat}</p>
        <p className="mt-1 type-label-medium text-on-surface-variant">Table {summary.energy.tableVersion}</p>
      </Card>
    </div>
  );
}

function ReportMetric({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="type-label-medium text-on-surface-variant">{label}</dt>
      <dd className="type-title-medium tabular-nums text-on-surface">{value}</dd>
    </div>
  );
}

type ScatterPoint = { id: string; label: string; score: number; costPico: number; low: number | null; high: number | null };

/** Models no other model beats on both score and cost, cheapest first. */
export function paretoFront<T extends { score: number; costPico: number }>(points: readonly T[]): T[] {
  const sorted = [...points].sort((a, b) => a.costPico - b.costPico || b.score - a.score);
  const front: T[] = [];
  for (const point of sorted) if (!front.length || point.score > front[front.length - 1]!.score) front.push(point);
  return front;
}

const TASK_TYPE_LABEL: Record<(typeof ROUTING_TASK_TYPES)[number], string> = {
  code: "Coding", math: "Math", reasoning: "Reasoning", knowledge: "Knowledge questions", summarization: "Summarization", general: "General requests",
};

function UseForRouting({ runId, winner }: { runId: string; winner: BenchCandidateSummary }) {
  const eligibility = useBenchWinner(runId, winner.candidateKey);
  const rules = useWinnerRules();
  const create = useCreateWinnerRule();
  const remove = useDeleteWinnerRule();
  const { show } = useSnackbar();
  const [taskType, setTaskType] = useState<(typeof ROUTING_TASK_TYPES)[number]>("general");
  const fromRun = (rules.data?.rules ?? []).filter((rule) => rule.runId === runId);
  if (!eligibility.data) return null;
  return (
    <Card variant="outlined">
      <div className="flex flex-wrap items-center gap-2">
        <Icon name="alt_route" size={20} className="text-primary" />
        <h2 className="type-title-medium text-on-surface">Use for routing</h2>
        <Badge tone={eligibility.data.eligible ? "success" : "neutral"}>{eligibility.data.eligible ? "Clear winner" : "No clear winner"}</Badge>
      </div>
      <p className="mt-2 type-body-medium text-on-surface">{eligibility.data.reason}</p>
      {eligibility.data.eligible ? (
        <div className="mt-3 flex flex-wrap items-end gap-3">
          <Select
            label="Task type"
            value={taskType}
            onValueChange={(value) => setTaskType(value as typeof taskType)}
            options={ROUTING_TASK_TYPES.map((value) => ({ value, label: TASK_TYPE_LABEL[value] }))}
          />
          <Button
            variant="tonal"
            icon="alt_route"
            loading={create.isPending}
            onClick={() =>
              create.mutate(
                { runId, candidateKey: winner.candidateKey, taskType },
                {
                  onSuccess: (result) => show({ message: result.summary }),
                  onError: (error) => show({ message: error.message }),
                },
              )
            }
          >
            Route {TASK_TYPE_LABEL[taskType].toLowerCase()} to {winner.label}
          </Button>
        </div>
      ) : null}
      <p className="mt-2 type-label-medium text-on-surface-variant">
        A rule sends requests of that type to this model first, ahead of the routing file&apos;s rules, and is checked
        against this run again when you add it.
      </p>
      {fromRun.length ? (
        <ul className="mt-3 space-y-1" aria-label="Routing rules from this run">
          {fromRun.map((rule) => (
            <li key={rule.id} className="flex flex-wrap items-center gap-2 type-body-medium text-on-surface">
              <span>
                {TASK_TYPE_LABEL[rule.taskType]} → {rule.modelId}
              </span>
              <Button variant="text" onClick={() => remove.mutate(rule.id)} aria-label={`Remove the ${TASK_TYPE_LABEL[rule.taskType]} rule`}>
                Remove
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
    </Card>
  );
}

const RERUN_EVERY = [
  { value: "24", label: "Every day" },
  { value: "168", label: "Every week" },
  { value: "6", label: "Every 6 hours" },
];

function ScheduledReruns({ runId }: { runId: string }) {
  const drift = useDrift();
  const create = useCreateDriftSchedule();
  const remove = useDeleteDriftSchedule();
  const { show } = useSnackbar();
  const [every, setEvery] = useState("24");
  const [limit, setLimit] = useState("0.01");
  if (!drift.data) return null;
  const state = drift.data;
  const mine = state.schedules.filter((schedule) => schedule.sourceRunId === runId);
  const limitUsd = Number(limit);
  const limitError = !(limitUsd > 0) ? "Enter a limit above $0." : limitUsd > state.dailyBudgetUsd ? `At most the daily budget, $${state.dailyBudgetUsd.toFixed(2)}.` : null;
  return (
    <Card variant="outlined">
      <div className="flex flex-wrap items-center gap-2">
        <Icon name="update" size={20} className="text-primary" />
        <h2 className="type-title-medium text-on-surface">Re-run on a schedule</h2>
        {state.available ? null : <Badge tone="neutral">Local gateway</Badge>}
      </div>
      <p className="mt-2 type-body-medium text-on-surface-variant">
        Models and providers change. A re-run repeats this benchmark and says which models are clearly better or worse
        than the run before. {state.note}
      </p>
      {state.enabled && !mine.length ? (
        <div className="mt-3 flex flex-wrap items-end gap-3">
          <Select label="How often" value={every} onValueChange={setEvery} options={RERUN_EVERY} />
          <TextField
            label="Limit per re-run (USD)"
            inputMode="decimal"
            value={limit}
            onChange={(event) => setLimit(event.target.value)}
            error={limitError ?? undefined}
            className="w-44"
          />
          <Button
            variant="tonal"
            icon="update"
            disabled={Boolean(limitError)}
            loading={create.isPending}
            onClick={() =>
              create.mutate(
                { sourceRunId: runId, everyHours: Number(every), budgetUsd: limitUsd },
                {
                  onSuccess: (result) => show({ message: `The first re-run starts ${formatDate(result.nextAt)}.` }),
                  onError: (error) => show({ message: error.message }),
                },
              )
            }
          >
            Schedule re-runs
          </Button>
        </div>
      ) : null}
      {mine.map((schedule) => (
        <div key={schedule.id} className="mt-3 space-y-1">
          <p className="type-body-medium text-on-surface">
            {RERUN_EVERY.find((option) => option.value === String(schedule.everyHours))?.label ?? `Every ${schedule.everyHours} hours`}, up to
            ${schedule.budgetUsd.toFixed(2)} each. Next {formatDate(schedule.nextAt)}. {schedule.runIds.length} re-run
            {schedule.runIds.length === 1 ? "" : "s"} so far.
          </p>
          <p className="type-body-medium text-on-surface">{schedule.latest ? schedule.latest.summary : "No re-run has finished yet."}</p>
          <Button variant="text" onClick={() => remove.mutate(schedule.id)}>
            Stop re-runs
          </Button>
        </div>
      ))}
    </Card>
  );
}

function BenchScatter({ points }: { points: ScatterPoint[] }) {
  const width = 560;
  const height = 240;
  const pad = { left: 48, right: 16, top: 16, bottom: 32 };
  const maxCost = Math.max(...points.map((point) => point.costPico), 1);
  const x = (cost: number) => pad.left + (cost / maxCost) * (width - pad.left - pad.right);
  const y = (score: number) => pad.top + (1 - score) * (height - pad.top - pad.bottom);

  return (
    <div className="mt-3 overflow-x-auto">
      <svg
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label={`Quality versus cost for ${points.map((point) => point.label).join(", ")}`}
        className="h-auto w-full min-w-[420px]"
      >
        {[0, 0.25, 0.5, 0.75, 1].map((tick) => (
          <g key={tick}>
            <line
              x1={pad.left}
              x2={width - pad.right}
              y1={y(tick)}
              y2={y(tick)}
              className="stroke-outline-variant"
              strokeWidth={1}
            />
            <text x={pad.left - 8} y={y(tick) + 4} textAnchor="end" className="fill-on-surface-variant text-[10px]">
              {formatPercent(tick)}
            </text>
          </g>
        ))}
        <line x1={pad.left} x2={pad.left} y1={pad.top} y2={height - pad.bottom} className="stroke-outline-variant" strokeWidth={1} />
        <line x1={pad.left} x2={width - pad.right} y1={height - pad.bottom} y2={height - pad.bottom} className="stroke-outline-variant" strokeWidth={1} />
        <text x={width - pad.right} y={height - 8} textAnchor="end" className="fill-on-surface-variant text-[10px]">
          Cost per 1k tasks
        </text>
        {(() => {
          const front = paretoFront(points);
          return front.length > 1 ? (
            <polyline
              points={front.map((point) => `${x(point.costPico)},${y(point.score)}`).join(" ")}
              fill="none"
              className="stroke-primary"
              strokeDasharray="4 4"
              strokeWidth={1}
            />
          ) : null;
        })()}
        {points.map((point) => {
          const cx = x(point.costPico);
          const onFront = paretoFront(points).some((entry) => entry.id === point.id);
          const label = point.label.length > 18 ? `${point.label.slice(0, 17)}…` : point.label;
          // Flip the label to the left of the dot when it would run past the plot.
          const flip = cx + 8 + label.length * 6 > width - pad.right;
          return (
            <g key={point.id}>
              {point.low !== null && point.high !== null ? (
                <line x1={cx} x2={cx} y1={y(point.low)} y2={y(point.high)} className="stroke-primary" strokeWidth={2} opacity={0.4} />
              ) : null}
              <circle cx={cx} cy={y(point.score)} r={onFront ? 6 : 5} className={onFront ? "fill-primary stroke-on-surface" : "fill-primary"} strokeWidth={onFront ? 2 : 0}>
                <title>
                  {point.label}: {formatPercent(point.score)} at {formatPicoUsd(point.costPico)} per 1k tasks
                </title>
              </circle>
              <text
                x={flip ? cx - 8 : cx + 8}
                y={y(point.score) + 4}
                textAnchor={flip ? "end" : "start"}
                className="fill-on-surface text-[10px]"
              >
                {label}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}

function TasksTab({ id, candidates }: { id: string; candidates: BenchCandidate[] }) {
  const [filter, setFilter] = useState<"all" | "wrong" | "errors">("all");
  const [candidate, setCandidate] = useState("all");
  const items = useBenchItems(id, filter, candidate === "all" ? "" : candidate);

  const options = useMemo(
    () => [
      { value: "all", label: "All candidates" },
      ...candidates.map((entry) => ({ value: candidateKey(entry), label: candidateLabel(entry) })),
    ],
    [candidates],
  );

  const columns: Column<BenchItem>[] = [
    {
      key: "task",
      header: "Task",
      width: "w-28",
      cell: (item) => <span className="truncate type-label-medium text-on-surface-variant">{item.taskId}</span>,
    },
    {
      key: "candidate",
      header: "Candidate",
      width: "flex-[2]",
      cell: (item) => <span className="truncate type-body-medium text-on-surface">{candidateLabel(item.candidate)}</span>,
    },
    {
      key: "score",
      header: "Score",
      width: "w-20",
      align: "end",
      cell: (item) => (
        <span className="type-body-medium tabular-nums text-on-surface">
          {item.score === null ? "—" : item.score === 1 ? "Pass" : item.score === 0 ? "Fail" : formatPercent(item.score)}
        </span>
      ),
    },
    {
      key: "latency",
      header: "Latency",
      width: "w-24",
      align: "end",
      hideBelow: "sm",
      cell: (item) => (
        <span className="type-body-medium tabular-nums text-on-surface-variant">
          {item.totalMs === null ? "—" : formatLatency(item.totalMs)}
        </span>
      ),
    },
    {
      key: "state",
      header: "State",
      width: "w-24",
      cell: (item) => <Badge tone={STATE_TONE[item.state]}>{item.state}</Badge>,
    },
    {
      key: "error",
      header: "Error",
      width: "flex-[2]",
      hideBelow: "md",
      cell: (item) => (
        <span className="truncate type-label-medium text-on-surface-variant" title={item.error ?? undefined}>
          {item.error ?? "—"}
        </span>
      ),
    },
  ];

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex flex-wrap gap-2" role="group" aria-label="Filter tasks">
          <Chip selected={filter === "all"} onClick={() => setFilter("all")}>
            All
          </Chip>
          <Chip selected={filter === "wrong"} onClick={() => setFilter("wrong")}>
            Wrong
          </Chip>
          <Chip selected={filter === "errors"} onClick={() => setFilter("errors")}>
            Errors
          </Chip>
        </div>
        <div className="ml-auto w-56">
          <Select label="Candidate" size="sm" value={candidate} options={options} onValueChange={setCandidate} />
        </div>
      </div>

      {items.isError ? (
        <ErrorState error={items.error} onRetry={() => void items.refetch()} title="Couldn't load task results" />
      ) : (
        <div className="rounded-card border border-outline-variant bg-surface-container-lowest">
          <DataList
            label="Task results"
            rows={items.data?.items ?? []}
            columns={columns}
            getRowKey={(item) => item.id}
            rowLabel={(item) => `${item.taskId}, ${candidateLabel(item.candidate)}, ${item.state}`}
            loading={items.isLoading}
            estimateSize={56}
            className="h-[420px]"
            empty={
              <EmptyState
                icon="checklist"
                title="No results in this view"
                description={
                  filter === "all"
                    ? "Task results appear here as the run executes."
                    : "Try another filter or wait for more tasks to finish."
                }
                action={
                  filter === "all" ? undefined : (
                    <Button variant="text" icon="filter_alt_off" onClick={() => setFilter("all")}>
                      Show all tasks
                    </Button>
                  )
                }
              />
            }
          />
        </div>
      )}
      <p className="type-label-medium text-on-surface-variant">
        Showing up to 200 matching requests. Scores are judged against the scorer for this task set.
      </p>
    </div>
  );
}

function SetupTab({ id, run }: { id: string; run: BenchRun }) {
  const { show } = useSnackbar();
  const exported = useBenchExport(id);
  const manifest = run.manifest;

  const download = () => {
    if (!exported.data) return;
    const blob = new Blob([JSON.stringify(exported.data, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `benchmark-${run.id}.json`;
    anchor.click();
    URL.revokeObjectURL(url);
    show({ message: "Export downloaded." });
  };

  const config = run.config;

  return (
    <div className="space-y-4">
      <Card variant="outlined">
        <h2 className="type-title-medium text-on-surface">Run configuration</h2>
        <dl className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <SetupField label="Task set" value={run.suiteName} />
          <SetupField label="Candidates" value={config.candidates.map(candidateLabel).join(", ")} />
          <SetupField label="Budget" value={formatCost(config.budgetUsd)} />
          <SetupField label="Spend" value={formatPicoUsd(run.spendPico)} />
          <SetupField label="Temperature" value={String(config.temperature)} />
          <SetupField label="Max tokens" value={formatNumber(config.maxTokens)} />
          {config.candidates.some((candidate) => candidate.kind === "model" && candidate.modelId.startsWith(LOCAL_MODEL_PREFIX)) ? (
            <SetupField label="Local models think first" value={config.localThinking === "off" ? "No" : "Yes"} />
          ) : null}
          <SetupField label="Repeats" value={String(config.repeats)} />
          <SetupField label="Concurrency" value={`${config.concurrency} total · ${config.perProviderConcurrency} per provider`} />
          <SetupField label="Provider pinned" value={config.pinProvider ? "Yes" : "No"} />
          <SetupField label="Created" value={`${formatDate(run.createdAt)} ${formatTime(run.createdAt)}`} />
          <SetupField label="Started" value={run.startedAt ? `${formatDate(run.startedAt)} ${formatTime(run.startedAt)}` : "—"} />
          <SetupField label="Finished" value={run.finishedAt ? `${formatDate(run.finishedAt)} ${formatTime(run.finishedAt)}` : "—"} />
        </dl>
      </Card>

      <Card variant="outlined">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="type-title-medium text-on-surface">Manifest</h2>
          {manifest ? <Badge tone="success">Recorded</Badge> : <Badge tone="neutral">Not started</Badge>}
        </div>
        {manifest ? (
          <div className="mt-3 space-y-3">
            <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              <SetupField label="Catalog version" value={manifest.catalogVersion} />
              <SetupField label="Gateway version" value={manifest.gatewayVersion} />
              <SetupField label="Policy version" value={manifest.policyVersion ?? "—"} />
              <SetupField label="Suite hash" value={manifest.suiteHash} />
              <SetupField label="Config hash" value={manifest.configHash} />
              <SetupField label="Energy table" value={manifest.energyTableVersion} />
              <SetupField label="Scorer version" value={manifest.scorerVersion ?? "1"} />
            </dl>
            <div>
              <p className="type-label-large text-on-surface-variant">Endpoints served</p>
              {Object.keys(manifest.endpointsServed).length === 0 ? (
                <p className="type-body-medium text-on-surface-variant">No endpoints recorded yet.</p>
              ) : (
                <ul className="mt-1 space-y-1">
                  {Object.entries(manifest.endpointsServed).map(([candidate, endpoints]) => (
                    <li key={candidate} className="type-body-medium text-on-surface">
                      <span className="text-on-surface-variant">{candidate}:</span> {endpoints.join(", ")}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        ) : (
          <p className="mt-1 type-body-medium text-on-surface-variant">
            The manifest is written when the run starts, so endpoints served and version hashes are recorded.
          </p>
        )}
      </Card>

      <Card variant="outlined">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="type-title-medium text-on-surface">Export</h2>
          <Badge tone="neutral">{exported.data ? formatNumber(exported.data.items.length) : "—"} items</Badge>
        </div>
        <p className="mt-1 type-body-medium text-on-surface-variant">
          Download the run, summary, manifest and every task result as JSON. Scores and costs are included.
        </p>
        <div className="mt-3">
          <Button variant="outlined" icon="download" loading={exported.isLoading} disabled={!exported.data} onClick={download}>
            Download JSON
          </Button>
        </div>
        {exported.isError ? (
          <p role="alert" className="mt-2 type-body-medium text-error">
            The export could not be loaded. Try again.
          </p>
        ) : null}
      </Card>

      <Card variant="outlined">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="type-title-medium text-on-surface">Energy</h2>
          <Badge tone="neutral">Estimate</Badge>
        </div>
        {run.summary ? (
          <p className="mt-1 type-body-medium text-on-surface-variant">{run.summary.energy.caveat}</p>
        ) : (
          <p className="mt-1 type-body-medium text-on-surface-variant">
            Energy estimates appear with the summary after the run finishes.
          </p>
        )}
      </Card>
    </div>
  );
}

function SetupField({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <dt className="type-label-medium text-on-surface-variant">{label}</dt>
      <dd className="truncate type-body-medium text-on-surface">{value}</dd>
    </div>
  );
}
