"use client";

import { useId, useRef, useState } from "react";
import { Button, SideSheet } from "@/components/ui";
import { RecommendationList } from "@/features/routing/recommendation-result";
import { ApiError } from "@/lib/api/client";
import { useOptimizePrompt } from "@/lib/api/queries";
import { MAX_PROMPT_OPTIMIZATION_CHARS, type PromptOptimization, type SmartRoutingResult } from "@/lib/api/schemas";

interface PromptOptimizerProps {
  draft: string;
  maxTokens: number;
  disabled?: boolean;
  onApply: (prompt: string) => void;
}

export function PromptOptimizer({ draft, maxTokens, disabled, onApply }: PromptOptimizerProps) {
  const mutation = useOptimizePrompt();
  const [submitted, setSubmitted] = useState<{ draft: string; maxTokens: number } | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const limitId = useId();
  const hasPrompt = Boolean(draft.trim());
  const overLimit = draft.length > MAX_PROMPT_OPTIMIZATION_CHARS;
  const stale = submitted !== null && (submitted.draft !== draft || submitted.maxTokens !== maxTokens);
  const result = mutation.data;
  const applicable = result && result.optimizedPrompt !== draft && !stale && !disabled;

  function preview() {
    if (!hasPrompt || disabled || overLimit) return;
    setSubmitted({ draft, maxTokens });
    mutation.mutate({ prompt: draft, max_tokens: maxTokens });
  }

  function close(restoreFocus = true) {
    setSubmitted(null);
    mutation.reset();
    if (restoreFocus) requestAnimationFrame(() => triggerRef.current?.focus());
  }

  return (
    <>
      {overLimit ? (
        <p id={limitId} className="type-label-medium text-on-surface-variant">
          Rewrite previews support up to {MAX_PROMPT_OPTIMIZATION_CHARS.toLocaleString("en-US")} characters.
        </p>
      ) : null}
      <Button
        ref={triggerRef}
        variant="text"
        size="lg"
        className="px-3"
        icon="auto_fix_high"
        aria-haspopup="dialog"
        aria-describedby={overLimit ? limitId : undefined}
        disabled={disabled || !hasPrompt || overLimit}
        onClick={preview}
      >
        Optimize prompt
      </Button>
      <SideSheet
        open={Boolean(submitted)}
        onOpenChange={(open) => { if (!open) close(); }}
        width="wide"
        title="Optimize prompt"
        description="Preview a rewrite and compare model recommendations for both versions."
        footer={
          <>
            <Button variant="text" size="lg" onClick={() => close()}>
              Keep original
            </Button>
            <Button
              size="lg"
              disabled={!applicable}
              onClick={() => {
                if (!applicable) return;
                close(false);
                onApply(result.optimizedPrompt);
              }}
            >
              Apply rewrite
            </Button>
          </>
        }
      >
        {stale ? (
          <p role="status" className="type-body-medium text-on-surface-variant">
            The draft or its settings changed. Close this preview and optimize the current draft.
          </p>
        ) : mutation.isPending ? (
          <p role="status" className="type-body-medium text-on-surface-variant">
            Preparing a rewrite and model recommendations…
          </p>
        ) : mutation.isError ? (
          <div className="space-y-3">
            <p role="alert" className="type-body-medium text-error">
              {mutation.error instanceof ApiError
                ? mutation.error.message
                : "The rewrite preview is unavailable. Try again."}
            </p>
            <Button variant="outlined" size="lg" onClick={preview}>
              Try again
            </Button>
          </div>
        ) : result && submitted ? (
          <OptimizationResult result={result} originalPrompt={submitted.draft} />
        ) : null}
      </SideSheet>
    </>
  );
}

function OptimizationResult({ result, originalPrompt }: { result: PromptOptimization; originalPrompt: string }) {
  const same = result.optimizedPrompt === originalPrompt;
  return (
    <div className="min-w-0 space-y-4">
      <p role="status" className="type-body-medium text-on-surface-variant">
        {result.source === "ollama"
          ? `Suggested by local Ollama${result.model ? ` · ${result.model}` : ""}`
          : "Suggested by the rules-based editor"}
      </p>
      {same ? (
        <p className="type-body-medium text-on-surface">The editor found no changes to suggest.</p>
      ) : (
        <section className="space-y-2">
          <h3 className="type-title-medium text-on-surface">Proposed rewrite</h3>
          <p className="whitespace-pre-wrap break-words rounded-xl bg-surface-container-high p-3 type-body-medium text-on-surface">
            {result.optimizedPrompt}
          </p>
          <details className="type-body-medium text-on-surface-variant">
            <summary className="state-layer min-h-12 cursor-pointer rounded-lg py-3 text-primary">View original draft</summary>
            <p className="whitespace-pre-wrap break-words py-1">{originalPrompt}</p>
          </details>
        </section>
      )}
      {result.changes.length ? (
        <section className="space-y-1.5">
          <h3 className="type-title-medium text-on-surface">What changed</h3>
          <ul className="list-disc space-y-1 pl-5 type-body-medium text-on-surface-variant">
            {result.changes.map((change, index) => <li key={index}>{change}</li>)}
          </ul>
        </section>
      ) : null}
      {result.clarifyingQuestion ? (
        <section className="space-y-1.5">
          <h3 className="type-title-medium text-on-surface">Clarifying question</h3>
          <p className="type-body-medium text-on-surface-variant">{result.clarifyingQuestion}</p>
        </section>
      ) : null}
      {result.notes.length ? (
        <ul className="space-y-1 type-body-medium text-on-surface-variant">
          {result.notes.map((note, index) => <li key={index}>{note}</li>)}
        </ul>
      ) : null}
      <ModelRecommendations title={same ? "Model recommendations" : "Models for the original prompt"} routing={result.original} />
      {!same ? <ModelRecommendations title="Models for the proposed rewrite" routing={result.optimized} /> : null}
    </div>
  );
}

function ModelRecommendations({ title, routing }: { title: string; routing: SmartRoutingResult }) {
  const headingId = useId();
  const options = routing.available.length ? routing.available : routing.overall.length ? routing.overall : routing.native;
  return (
    <section aria-labelledby={headingId} className="space-y-2 border-t border-outline-variant pt-3">
      <h3 id={headingId} className="type-title-medium text-on-surface">{title}</h3>
      {options.length ? (
        <>
          <p className="type-label-large text-on-surface-variant">
            {routing.available.length ? "Top configured models" : routing.overall.length ? "Top catalog matches" : "Native API matches"}
          </p>
          <RecommendationList options={options.slice(0, 3)} />
        </>
      ) : (
        <p className="type-body-medium text-on-surface-variant">No eligible models found.</p>
      )}
    </section>
  );
}
