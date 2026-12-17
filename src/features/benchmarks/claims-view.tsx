"use client";

import Link from "next/link";
import { useState } from "react";
import { Badge, Button, Card, DataList, EmptyState, Select, Skeleton, type Column } from "@/components/ui";
import { ErrorState } from "@/components/error-state";
import { PageHeader } from "@/components/page-header";
import { useBenchClaims } from "@/lib/api/queries";
import type { BenchClaims } from "@/lib/api/schemas";
import { formatPercent } from "@/lib/utils/format";

/**
 * "Do the claims hold?" The research artifact labels every category affinity
 * with an evidence level. A and B rest on measurements; C and D are priors, and
 * the copy has to say so rather than presenting a prior as a finding.
 */

const CATEGORIES = [
  { value: "code", label: "Code" },
  { value: "math", label: "Math" },
  { value: "reasoning", label: "Reasoning" },
  { value: "knowledge", label: "Knowledge" },
  { value: "summarization", label: "Summarization" },
  { value: "long-context", label: "Long context" },
  { value: "tool-use", label: "Tool use" },
  { value: "instruction-following", label: "Instruction following" },
  { value: "multilingual", label: "Multilingual" },
  { value: "vision", label: "Vision" },
  { value: "creative", label: "Creative" },
  { value: "general-chat", label: "General chat" },
] as const;

const EVIDENCE_TONE = { A: "success", B: "success", C: "neutral", D: "warning" } as const;

type ClaimRow = BenchClaims["models"][number];

export function ClaimsView() {
  const [category, setCategory] = useState<string>("code");
  const [limit, setLimit] = useState(100);
  const claims = useBenchClaims(category, limit);
  const data = claims.data;

  const columns: Column<ClaimRow>[] = [
    {
      key: "model",
      header: "Model",
      width: "flex-[2]",
      cell: (model) => (
        <div className="min-w-0">
          <p className="truncate type-body-medium text-on-surface">{model.id}</p>
          <p className="truncate type-label-medium text-on-surface-variant">{model.tier}</p>
        </div>
      ),
    },
    {
      key: "claimed",
      header: "Claimed",
      width: "w-24",
      align: "end",
      // On a phone the evidence and measured columns carry the story; four
      // columns squeeze the model name to nothing.
      hideBelow: "sm",
      cell: (model) => (
        <span className="type-body-medium tabular-nums text-on-surface">
          {model.affinity === null ? "—" : formatPercent(model.affinity)}
        </span>
      ),
    },
    {
      key: "evidence",
      header: "Evidence",
      width: "w-24",
      align: "end",
      cell: (model) =>
        model.evidence ? (
          <Badge tone={EVIDENCE_TONE[model.evidence]}>
            {model.evidence}
            <span className="sr-only">
              {model.evidence === "A" || model.evidence === "B"
                ? " (measured)"
                : " (labelled prior, not measured)"}
            </span>
          </Badge>
        ) : (
          <span className="type-body-medium text-on-surface-variant">—</span>
        ),
    },
    {
      key: "measured",
      header: "Measured here",
      width: "w-32",
      align: "end",
      cell: (model) => (
        <span className="type-body-medium tabular-nums text-on-surface">
          {model.measured ? formatPercent(model.measured.score) : "—"}
        </span>
      ),
    },
    {
      key: "runs",
      header: "Runs",
      width: "w-16",
      align: "end",
      hideBelow: "sm",
      cell: (model) => (
        <span className="type-body-medium tabular-nums text-on-surface-variant">{model.measured?.runs ?? 0}</span>
      ),
    },
  ];

  return (
    <div>
      <PageHeader
        description="Every category affinity in the research artifact carries an evidence level. A and B rest on measurements; C and D are priors and are not claimed as findings."
        actions={
          <Link href="/dashboard/benchmarks">
            <Button variant="text" icon="arrow_back">
              All benchmarks
            </Button>
          </Link>
        }
      />

      <div className="mb-4 flex flex-wrap items-end gap-3">
        <Select
          label="Category"
          value={category}
          options={[...CATEGORIES]}
          onValueChange={(next) => {
            setCategory(next);
            setLimit(100);
          }}
          className="w-56"
        />
        {data ? (
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone="neutral">{data.total} models</Badge>
            <Badge tone={data.supported > 0 ? "success" : "warning"}>{data.supported} with measured evidence</Badge>
            <Badge tone="neutral">{data.measuredLocally} measured here</Badge>
          </div>
        ) : null}
      </div>

      {claims.isError ? (
        <ErrorState error={claims.error} onRetry={() => void claims.refetch()} title="Couldn't load the claims" />
      ) : claims.isLoading || !data ? (
        <div className="space-y-2">
          {[0, 1, 2, 3].map((row) => (
            <Skeleton key={row} className="h-16" />
          ))}
        </div>
      ) : data.models.length === 0 ? (
        <Card variant="outlined">
          <EmptyState
            icon="fact_check"
            title="No claims in this category"
            description="The research artifact has no affinity for this category yet."
          />
        </Card>
      ) : (
        <>
          <p className="mb-3 type-body-medium text-on-surface-variant">{data.note}</p>
          <div className="rounded-card border border-outline-variant bg-surface-container-lowest">
            <DataList
              label="Research claims"
              rows={data.models}
              columns={columns}
              getRowKey={(model) => model.id}
              rowLabel={(model) =>
                `${model.id}, claimed ${model.affinity === null ? "none" : formatPercent(model.affinity)}, evidence ${model.evidence ?? "none"}`
              }
              estimateSize={64}
              className="h-[calc(100dvh-380px)] min-h-[320px]"
            />
          </div>
          {data.shown < data.total && limit < 500 ? (
            <div className="mt-2 text-right">
              <Button
                variant="text"
                onClick={() => setLimit((current) => Math.min(500, current + 200))}
                loading={claims.isFetching}
              >
                Show more
              </Button>
            </div>
          ) : null}
          <p className="mt-3 type-label-medium text-on-surface-variant">
            Showing {data.shown} of {data.total} claims from {data.version}. &ldquo;Measured here&rdquo; averages
            completed benchmark runs in this installation; an empty cell means no local run has graded that model yet.
          </p>
        </>
      )}
    </div>
  );
}
