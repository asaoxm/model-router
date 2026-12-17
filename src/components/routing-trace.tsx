import { Badge, Icon, StatusDot } from "@/components/ui";
import type { RoutingTrace, TraceCandidate } from "@/lib/api/schemas";
import { formatCost, formatLatency } from "@/lib/utils/format";

const TIER_LABEL = { small: "Small", medium: "Medium", large: "Large" } as const;

function CandidateRow({ candidate, muted }: { candidate: TraceCandidate; muted?: boolean }) {
  return (
    <li className="flex flex-wrap items-center gap-x-2 gap-y-1 py-2">
      <span className={muted ? "type-body-medium text-on-surface-variant" : "type-body-medium text-on-surface"}>
        {candidate.modelName}
      </span>
      <span className="type-label-medium text-on-surface-variant">via {candidate.providerName}</span>
      <Badge tone={muted ? "neutral" : "primary"}>{TIER_LABEL[candidate.tier]}</Badge>
      {candidate.latencyMs > 0 ? (
        <span className="type-label-medium text-on-surface-variant">{formatLatency(candidate.latencyMs)}</span>
      ) : null}
      {candidate.estimatedCostUsd !== null && candidate.estimatedCostUsd > 0 ? (
        <span className="type-label-medium text-on-surface-variant">{formatCost(candidate.estimatedCostUsd)}</span>
      ) : null}
      {candidate.reason ? (
        <span className="w-full type-label-medium text-on-surface-variant">{candidate.reason}</span>
      ) : null}
    </li>
  );
}

export function RoutingTraceView({ trace }: { trace: RoutingTrace }) {
  return (
    <div className="space-y-5">
      <section>
        <h3 className="type-label-large uppercase tracking-wide text-on-surface-variant">Chosen</h3>
        <div className="mt-2 rounded-card bg-primary-container/50 p-3">
          <div className="flex items-center gap-2">
            <Icon name="check_circle" size={20} className="text-primary" />
            <span className="type-body-large text-on-surface">{trace.selected.modelName}</span>
          </div>
          <p className="mt-1 type-body-medium text-on-surface-variant">
            {trace.selected.providerName} · {formatLatency(trace.selected.latencyMs)}
            {trace.selected.estimatedCostUsd === null ? "" : " · " + formatCost(trace.selected.estimatedCostUsd)}
          </p>
          {trace.selected.reason ? (
            <p className="mt-1 type-label-medium text-on-surface-variant">{trace.selected.reason}</p>
          ) : null}
        </div>
      </section>

      {trace.rulesApplied.length > 0 ? (
        <section>
          <h3 className="type-label-large uppercase tracking-wide text-on-surface-variant">Rules applied</h3>
          <ul className="mt-2 space-y-1">
            {trace.rulesApplied.map((rule) => (
              <li key={rule} className="flex items-start gap-2 type-body-medium text-on-surface">
                <Icon name="rule" size={18} className="mt-0.5 text-primary" />
                {rule}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <section>
        <h3 className="type-label-large uppercase tracking-wide text-on-surface-variant">
          If that fails, try in order
        </h3>
        {trace.fallbacks.length === 0 ? (
          <p className="mt-2 type-body-medium text-on-surface-variant">No other option was available.</p>
        ) : (
          <ol className="mt-1 divide-y divide-outline-variant/60">
            {trace.fallbacks.map((candidate, index) => (
              <div key={`${candidate.modelId}-${candidate.providerId}`} className="flex gap-2">
                <span className="mt-2 type-label-large text-on-surface-variant">{index + 1}</span>
                <CandidateRow candidate={candidate} />
              </div>
            ))}
          </ol>
        )}
      </section>

      <section>
        <h3 className="type-label-large uppercase tracking-wide text-on-surface-variant">Filtered out</h3>
        <ul className="mt-1 divide-y divide-outline-variant/60">
          {trace.filtered.map((candidate) => (
            <CandidateRow key={`${candidate.modelId}-${candidate.providerId}-filtered`} candidate={candidate} muted />
          ))}
        </ul>
      </section>

      <section>
        <h3 className="type-label-large uppercase tracking-wide text-on-surface-variant">Signals</h3>
        <div className="mt-2 flex flex-wrap gap-1.5">
          {trace.signals.map((signal) => (
            <Badge key={signal} tone="neutral">
              {signal}
            </Badge>
          ))}
        </div>
        <p className="mt-3 flex items-center gap-1.5 type-label-medium text-on-surface-variant">
          <StatusDot tone="success" label="Nothing was sent to a model" />
        </p>
      </section>
    </div>
  );
}
