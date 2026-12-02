"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { Badge, Button, Card, Icon, Skeleton, StatusDot } from "@/components/ui";
import { ErrorState } from "@/components/error-state";
import { RoutingTraceView } from "@/components/routing-trace";
import { useRequest, useSettings } from "@/lib/api/queries";
import { formatCost, formatDate, formatLatency, formatNumber, formatTime } from "@/lib/utils/format";

const OUTCOME = {
  success: { icon: "check_circle", tone: "text-success", label: "Succeeded" },
  error: { icon: "error", tone: "text-error", label: "Failed" },
  timeout: { icon: "timer_off", tone: "text-warning", label: "Timed out" },
  skipped: { icon: "remove_circle", tone: "text-on-surface-variant", label: "Skipped" },
} as const;

export function RequestDetail({ id }: { id: string }) {
  const router = useRouter();
  const request = useRequest(id);
  const settings = useSettings();

  if (request.isError) {
    return (
      <div className="space-y-4">
        <Button variant="text" icon="arrow_back" onClick={() => router.push("/dashboard/activity")}>
          Back to Activity
        </Button>
        <ErrorState error={request.error} onRetry={() => void request.refetch()} title="Couldn't load this request" />
      </div>
    );
  }

  if (request.isLoading || !request.data) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-8 w-48" />
        <Skeleton className="h-32" />
        <Skeleton className="h-40" />
      </div>
    );
  }

  const row = request.data;

  return (
    <div className="space-y-5">
      <div>
        <Link href="/dashboard/activity" className="inline-flex items-center gap-1 rounded-pill px-2 py-1 type-label-large text-primary hover:bg-primary/8">
          <Icon name="arrow_back" size={18} />
          Activity
        </Link>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <h2 className="type-headline-small text-on-surface">{row.servedModel}</h2>
          <Badge tone={row.status === "ok" ? "success" : "error"}>{row.status === "ok" ? "Succeeded" : "Failed"}</Badge>
          {row.retried ? <Badge tone="warning">Retried</Badge> : null}
        </div>
        <p className="mt-1 type-body-medium text-on-surface-variant">
          {formatDate(row.at)} at {formatTime(row.at)} · <span className="font-mono">{row.id}</span>
        </p>
      </div>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Card variant="filled" className="p-4">
          <p className="type-label-medium text-on-surface-variant">Latency</p>
          <p className="type-title-large text-on-surface">{formatLatency(row.latencyMs)}</p>
        </Card>
        <Card variant="filled" className="p-4">
          <p className="type-label-medium text-on-surface-variant">Tokens</p>
          <p className="type-title-large text-on-surface">
            {formatNumber(row.promptTokens + row.completionTokens)}
          </p>
        </Card>
        <Card variant="filled" className="p-4">
          <p className="type-label-medium text-on-surface-variant">Cost</p>
          <p className="type-title-large text-on-surface">{formatCost(row.costUsd)}</p>
        </Card>
        <Card variant="filled" className="p-4">
          <p className="type-label-medium text-on-surface-variant">Requested</p>
          <p className="truncate type-title-medium text-on-surface">{row.requestedModel}</p>
        </Card>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <h3 className="type-title-medium text-on-surface">Attempts</h3>
          <ol className="mt-3 space-y-3">
            {row.attempts.map((attempt, index) => {
              const outcome = OUTCOME[attempt.outcome];
              return (
                <li key={`${attempt.providerId}-${index}`} className="flex gap-3">
                  <div className="flex flex-col items-center">
                    <Icon name={outcome.icon} size={20} className={outcome.tone} />
                    {index < row.attempts.length - 1 ? <span className="mt-1 w-px flex-1 bg-outline-variant" /> : null}
                  </div>
                  <div className="pb-1">
                    <p className="type-body-medium text-on-surface">
                      {attempt.providerName} · {outcome.label}
                    </p>
                    <p className="type-label-medium text-on-surface-variant">
                      {formatTime(attempt.at)} · {formatLatency(attempt.latencyMs)}
                      {attempt.reason ? ` · ${attempt.reason}` : ""}
                    </p>
                  </div>
                </li>
              );
            })}
          </ol>
        </Card>

        <Card>
          <h3 className="type-title-medium text-on-surface">Content</h3>
          {row.prompt || row.response ? (
            <div className="mt-3 space-y-3">
              {row.prompt ? (
                <div>
                  <p className="type-label-medium text-on-surface-variant">Prompt</p>
                  <p className="mt-1 whitespace-pre-wrap type-body-medium text-on-surface">{row.prompt}</p>
                </div>
              ) : null}
              {row.response ? (
                <div>
                  <p className="type-label-medium text-on-surface-variant">Response</p>
                  <p className="mt-1 whitespace-pre-wrap type-body-medium text-on-surface">{row.response}</p>
                </div>
              ) : null}
            </div>
          ) : (
            <div className="mt-3 rounded-lg bg-surface-container-high p-3">
              <p className="type-body-medium text-on-surface-variant">
                Prompts aren&apos;t stored. You can turn this on in{" "}
                <Link href="/dashboard/settings/data-and-privacy" className="text-primary underline">
                  Settings &gt; Data &amp; privacy
                </Link>
                .
              </p>
              {settings.data?.storePrompts ? null : (
                <p className="mt-1 type-label-medium text-on-surface-variant">
                  Logging is {settings.data?.keepRequestLog ? "on" : "off"} for metadata only.
                </p>
              )}
            </div>
          )}
        </Card>
      </div>

      {row.trace ? (
        <Card>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="type-title-medium text-on-surface">Why this model?</h3>
            <StatusDot tone="success" label="Recorded at request time" />
          </div>
          <div className="mt-3">
            <RoutingTraceView trace={row.trace} />
          </div>
        </Card>
      ) : null}
    </div>
  );
}
