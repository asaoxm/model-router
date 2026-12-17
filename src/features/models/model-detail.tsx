"use client";

import Link from "next/link";
import { useState } from "react";
import {
  Badge,
  Button,
  Chip,
  Icon,
  IconButton,
  SideSheet,
  Skeleton,
  StatusDot,
  useSnackbar,
} from "@/components/ui";
import { ErrorState } from "@/components/error-state";
import { useModelById, useModelEndpoints, useTestModel } from "@/lib/api/queries";
import type { Model } from "@/lib/api/schemas";
import { formatContext, formatDate, formatPrice, formatLatency } from "@/lib/utils/format";

const CAPABILITY_LABEL: Record<string, string> = {
  tools: "Tools",
  vision: "Vision",
  reasoning: "Reasoning",
  json: "JSON",
  embedding: "Embedding",
};

export function formatCatalogPrices(model: Model, separator = " / "): string {
  const prices = model.publishedPrice ?? { input: model.inputPricePerMTok, output: model.outputPricePerMTok };
  const format = (price: number | null) => price === null ? "—" : price > 0 && price < 0.01
    ? "$" + price.toLocaleString("en", { maximumFractionDigits: 6 }) : formatPrice(price);
  return [format(prices.input), format(prices.output)].join(separator);
}

function ModelResearchDetails({ model }: { model: Model }) {
  const research = model.research;
  if (!research) return null;
  const labels: Record<string, string> = {
    vendor: "Developer", family: "Family", open_weights: "Open weights", params_total_b: "Parameters (billions)",
    params_active_b: "Active parameters (billions)", knowledge_cutoff: "Knowledge cutoff",
    reasoning_effort_levels: "Reasoning effort levels", training_compute_flop: "Estimated training compute (FLOP)",
    tokens_trained_t: "Training tokens (trillions)", cache_read_price: "Cache read (USD per 1M tokens)",
    cache_write_price: "Cache write (USD per 1M tokens)", long_context_threshold_tokens: "Long context price threshold (tokens)",
  };
  const display = (value: string | number | boolean) => typeof value === "boolean" ? (value ? "Yes" : "No")
    : typeof value === "number" ? new Intl.NumberFormat(undefined, { maximumSignificantDigits: 8 }).format(value)
    : value.replaceAll("|", ", ");
  const facts = Object.entries(research.facts).filter(([key]) => key !== "display_name");
  return (
    <section className="space-y-3">
      <h3 className="type-title-medium text-on-surface">Research details</h3>
      <div className="flex flex-wrap gap-2">
        {research.facts.status ? <Badge tone="neutral">{String(research.facts.status)}</Badge> : null}
        {research.facts.license ? <Badge tone="neutral">{String(research.facts.license)}</Badge> : null}
        {model.modalities?.input.length ? <Badge tone="neutral">Input · {model.modalities.input.join(", ")}</Badge> : null}
        {model.modalities?.output.length || research.facts.output_embedding === true ? (
          <Badge tone="neutral">Output · {[...(model.modalities?.output ?? []), ...(research.facts.output_embedding === true ? ["embedding"] : [])].join(", ")}</Badge>
        ) : null}
      </div>
      {Object.keys(research.scores).length ? (
        <div>
          <p className="type-label-large text-on-surface">Independent benchmark affinities</p>
          <ul className="mt-1 space-y-1 type-body-medium text-on-surface-variant">
            {Object.entries(research.scores).map(([category, score]) => (
              <li key={category} className="capitalize">{category} · {score.affinity.toFixed(2)} (conservative bound {score.lower.toFixed(2)})</li>
            ))}
          </ul>
        </div>
      ) : null}
      {research.codeObservation ? (
        <p className="type-body-medium text-on-surface-variant">
          {research.codeObservation.benchmark} · {research.codeObservation.percent.toFixed(1)}% · {research.codeObservation.setting} · {research.codeObservation.runDate}
        </p>
      ) : null}
      <details>
        <summary className="cursor-pointer py-2 type-label-large text-primary">All sourced facts</summary>
        <dl className="grid grid-cols-2 gap-x-4 gap-y-2 type-body-medium">
          {facts.flatMap(([key, value]) => [
            <dt key={key + "-key"} className="capitalize text-on-surface-variant">{labels[key] ?? key.replaceAll("_", " ")}</dt>,
            <dd key={key} className="break-words text-on-surface">{
              key.endsWith("_url") && typeof value === "string" && /^https?:\/\//i.test(value)
                ? <a href={value} target="_blank" rel="noreferrer" className="text-primary underline">Open source page</a>
                : display(value)
            }</dd>,
          ])}
        </dl>
      </details>
      {research.sources.length ? (
        <ul className="flex flex-wrap gap-3 type-label-medium">
          {research.sources.filter(({ url }) => /^https?:\/\//i.test(url)).map(({ url, publisher }) => (
            <li key={url}>
              <a href={url} target="_blank" rel="noreferrer" className="text-primary underline">{publisher}</a>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

export function ModelDetail({ modelId, onClose }: { modelId: string | null; onClose: () => void }) {
  const model = useModelById(modelId);
  const endpoints = useModelEndpoints(modelId);
  const test = useTestModel();
  const { show } = useSnackbar();
  const [results, setResults] = useState<Record<string, string>>({});

  const copy = async (value: string, message: string) => {
    try {
      await navigator.clipboard.writeText(value);
      show({ message });
    } catch {
      show({ message: "Copy failed. Select the text instead." });
    }
  };

  return (
    <SideSheet
      open={Boolean(modelId)}
      onOpenChange={(open) => !open && onClose()}
      title={model.data?.name ?? "Model details"}
      description={model.data ? model.data.author : undefined}
      footer={
        model.data ? (
          <>
            <Button variant="outlined" icon="content_copy" onClick={() => void copy(model.data!.id, "Model ID copied")}>
              Copy model ID
            </Button>
            <Link href={`/dashboard/playground?model=${encodeURIComponent(model.data.id)}`}>
              <Button icon="chat_bubble">Open in Playground</Button>
            </Link>
          </>
        ) : null
      }
    >
      {model.isError ? (
        <ErrorState error={model.error} onRetry={() => void model.refetch()} />
      ) : model.isLoading || !model.data ? (
        <div className="space-y-3">
          <Skeleton className="h-4 w-2/3" />
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-20" />
          <Skeleton className="h-32" />
        </div>
      ) : (
        <div className="space-y-5">
          <section>
            <div className="flex items-center gap-2">
              <code className="min-w-0 flex-1 truncate rounded-field bg-surface-container-high px-2 py-1 font-mono text-[13px] text-on-surface">
                {model.data.id}
              </code>
              <IconButton
                icon="content_copy"
                size="sm"
                label="Copy model ID"
                onClick={() => void copy(model.data!.id, "Model ID copied")}
              />
            </div>
            {model.data.description ? (
              <p className="mt-3 type-body-medium text-on-surface-variant">{model.data.description}</p>
            ) : null}
            <div className="mt-3 flex flex-wrap gap-1.5">
              {model.data.capabilities.length === 0 ? (
                <Badge tone="neutral">{model.data.modalities?.output.length ? "Catalog metadata" : "Capabilities unavailable"}</Badge>
              ) : (
                model.data.capabilities.map((capability) => (
                  <Chip key={capability} variant="assist" className="pointer-events-none" icon="check">
                    {CAPABILITY_LABEL[capability] ?? capability}
                  </Chip>
                ))
              )}
            </div>
          </section>

          <section className="grid grid-cols-2 gap-3">
            <div>
              <p className="type-label-medium text-on-surface-variant">Context</p>
              <p className="type-body-large text-on-surface">{model.data.contextWindow ? formatContext(model.data.contextWindow) + " tokens" : "—"}</p>
            </div>
            <div>
              <p className="type-label-medium text-on-surface-variant">Max output</p>
              <p className="type-body-large text-on-surface">
                {model.data.maxOutput ? `${formatContext(model.data.maxOutput)} tokens` : "—"}
              </p>
            </div>
            <div>
              <p className="type-label-medium text-on-surface-variant">Price per 1M tokens</p>
              <p className="type-body-large text-on-surface">
                {formatCatalogPrices(model.data)} (input / output)
              </p>
            </div>
            <div>
              <p className="type-label-medium text-on-surface-variant">Released</p>
              <p className="type-body-large text-on-surface">{model.data.releasedAt ? formatDate(model.data.releasedAt) : "—"}</p>
            </div>
          </section>

          <ModelResearchDetails model={model.data} />
          <section>
            <h3 className="type-title-medium text-on-surface">Providers for this model</h3>
            {endpoints.isLoading ? (
              <div className="mt-2 space-y-2">
                <Skeleton className="h-14" />
                <Skeleton className="h-14" />
              </div>
            ) : endpoints.data && endpoints.data.length > 0 ? (
              <ul className="mt-2 divide-y divide-outline-variant/60">
                {endpoints.data.map((endpoint) => (
                  <li key={endpoint.id} className="py-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <StatusDot
                        tone={endpoint.status === "ready" ? "success" : endpoint.status === "degraded" ? "warning" : "error"}
                        label={endpoint.status === "ready" ? "Ready" : endpoint.status === "degraded" ? "Degraded" : "Paused"}
                      />
                      <span className="type-body-medium text-on-surface">{endpoint.providerName}</span>
                      {endpoint.local ? <Badge tone="primary">Local</Badge> : null}
                      <Button
                        size="sm"
                        variant="text"
                        className="ml-auto"
                        loading={test.isPending && test.variables === model.data!.id}
                        onClick={() =>
                          test.mutate(model.data!.id, {
                            onSuccess: (result) =>
                              setResults((current) => ({
                                ...current,
                                [endpoint.id]: `${result.message} ${formatLatency(result.latencyMs)}`,
                              })),
                            onError: (error) =>
                              setResults((current) => ({ ...current, [endpoint.id]: error.message })),
                          })
                        }
                      >
                        Test
                      </Button>
                    </div>
                    <p className="mt-1 type-label-medium text-on-surface-variant">
                      {formatPrice(endpoint.inputPricePerMTok)} / {formatPrice(endpoint.outputPricePerMTok)} per 1M tokens
                      {" · "}
                      {formatContext(endpoint.contextWindow)} context
                      {endpoint.quantization ? ` · ${endpoint.quantization}` : ""}
                    </p>
                    {results[endpoint.id] ? (
                      <p className="mt-1 flex items-center gap-1 type-label-medium text-success">
                        <Icon name="check_circle" size={14} />
                        {results[endpoint.id]}
                      </p>
                    ) : null}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-2 type-body-medium text-on-surface-variant">
                This catalog entry has no configured gateway offering.
              </p>
            )}
          </section>
        </div>
      )}
    </SideSheet>
  );
}
