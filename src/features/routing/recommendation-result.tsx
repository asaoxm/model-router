import Link from "next/link";
import { Badge } from "@/components/ui";
import type { SmartRoutingResult } from "@/lib/api/schemas";

export function RecommendationList({ options }: { options: SmartRoutingResult["overall"] }) {
  return (
    <ol className="divide-y divide-outline-variant rounded-xl border border-outline-variant">
      {options.map((option, index) => (
        <li key={option.modelId} className="space-y-1.5 p-3">
          <div className="flex flex-wrap items-center gap-2">
            <Link href={"/dashboard/models?model=" + encodeURIComponent(option.modelId)} className="type-title-medium text-primary hover:underline">
              {index + 1}. {option.modelName}
            </Link>
            <Badge tone={option.evidence === "benchmark" ? "success" : "neutral"}>
              {option.evidence === "benchmark" ? "Benchmark evidence" : "Catalog fit"}
            </Badge>
          </div>
          <p className="type-label-medium text-on-surface-variant">
            {option.providerName} · {option.surface === "native" ? "Native API" : option.configured ? "Configured" : "Setup required"}
            {option.estimatedCostUsd === null ? "" : " · Estimated text cost $" + option.estimatedCostUsd.toLocaleString("en", { maximumFractionDigits: 9 })}
          </p>
          <ul className="space-y-1 type-body-medium text-on-surface-variant">
            {option.reasoning.map((reason) => <li key={reason}>{reason}</li>)}
          </ul>
        </li>
      ))}
    </ol>
  );
}

export function RecommendationResult({ result }: { result: SmartRoutingResult }) {
  const { assessment, available, overall, native, notes } = result;
  const same = available.length === overall.length && available.every((entry, index) =>
    entry.modelId === overall[index]?.modelId && entry.providerId === overall[index]?.providerId);
  return (
    <div className="space-y-4 border-t border-outline-variant pt-4" aria-live="polite">
      <section className="space-y-2">
        <h3 className="type-title-medium text-on-surface">{assessment.task}</h3>
        <div className="flex flex-wrap gap-2">
          <Badge tone="neutral">{assessment.complexity}</Badge>
          <Badge tone="neutral">Input · {assessment.modalities.join(", ")}</Badge>
          {assessment.structuredOutput ? <Badge tone="primary">Structured JSON</Badge> : null}
        </div>
        <dl className="space-y-2 type-body-medium text-on-surface-variant">
          {([["Research", assessment.research], ["Planning", assessment.planning], ["Split into parts", assessment.decomposition]] as const)
            .flatMap(([label, advice]) => [
              <dt key={label} className="type-label-large text-on-surface">{label} · {advice.recommended ? "Recommended" : "Not needed"}</dt>,
              <dd key={label + "-reason"}>{advice.reason}</dd>,
            ])}
        </dl>
        {assessment.decomposition.steps.length ? (
          <ol className="list-decimal space-y-1 pl-5 type-body-medium text-on-surface-variant">
            {assessment.decomposition.steps.map((step) => <li key={step}>{step}</li>)}
          </ol>
        ) : null}
      </section>
      {available.length ? (
        <section className="space-y-2">
          <h3 className="type-title-medium text-on-surface">Top configured models</h3>
          <RecommendationList options={available} />
        </section>
      ) : null}
      {overall.length && !same ? (
        <section className="space-y-2">
          <h3 className="type-title-medium text-on-surface">Top catalog models</h3>
          <RecommendationList options={overall} />
        </section>
      ) : null}
      {native.length ? (
        <section className="space-y-2">
          <h3 className="type-title-medium text-on-surface">Native API options</h3>
          <RecommendationList options={native} />
        </section>
      ) : null}
      <ul className="space-y-1 type-body-medium text-on-surface-variant">
        {[...notes, ...assessment.notes].map((note) => <li key={note}>{note}</li>)}
      </ul>
    </div>
  );
}
