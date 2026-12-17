"use client";

import { useId, useState } from "react";
import Link from "next/link";
import { Badge, Button, IconButton, SideSheet, TextField, buttonVariants } from "@/components/ui";
import { USE_MOCKS } from "@/lib/api/client";
import { EMPTY_MODEL_FILTERS, useCreateTaskSet, useModels, useTestPrompts } from "@/lib/api/queries";
import {
  MAX_PROMPT_TEST_CALLS, PROMPT_TEST_RUBRICS, promptTestInputSchema, type PromptTestInput, type PromptTestResult,
} from "@/lib/api/schemas";
import { bestVariant, canSaveAsTaskSet, taskSetFromPromptTest } from "../../../server/prompts/prompt-task-set";
import { formatCost } from "@/lib/utils/format";

const CHECKS = [
  { value: "contains", label: "Answer contains the expected text" },
  { value: "exact", label: "Answer is exactly the expected text" },
  { value: "regex", label: "Answer matches the expected pattern" },
  { value: "judge", label: "An AI grader judges it against the expected answer" },
] as const;

const RUBRIC_LABEL: Record<(typeof PROMPT_TEST_RUBRICS)[number], string> = {
  correctness: "Correct (facts and final answer)",
  helpfulness: "Helpful (relevant, complete, no filler)",
  instruction_following: "Follows every instruction (format, length, fields)",
};
type Check = (typeof CHECKS)[number]["value"];

const VERDICT = {
  "clearly-better": { label: "Clearly better", tone: "success" },
  "clearly-worse": { label: "Clearly worse", tone: "error" },
  "no-clear-difference": { label: "No clear difference", tone: "neutral" },
} as const;

const ROUTES = new Set(["auto", "cheapest", "fastest"]);
const percent = (value: number) => `${Math.round(value * 100)}%`;

/** One example per line: `input => expected`. The last `=>` splits, so inputs may contain arrows. */
export function parseExamples(text: string): Array<{ input: string; expected: string }> {
  return text.split(/\r?\n/).filter((line) => line.trim()).map((line) => {
    const split = line.lastIndexOf("=>");
    return split < 0 ? { input: line.trim(), expected: "" } : { input: line.slice(0, split).trim(), expected: line.slice(split + 2).trim() };
  });
}

export function PromptTestSheet({
  open,
  onOpenChange,
  draft,
  model,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  draft: string;
  /** The Playground's current model; used when it names a specific model. */
  model: string;
}) {
  return (
    <SideSheet
      open={open}
      onOpenChange={onOpenChange}
      width="wide"
      title="Test prompt on examples"
      description="Run prompt variants on your own examples with one model, and see which passes more."
    >
      {/* Remount per opening so the form starts from the current draft. */}
      {open ? <PromptTestForm draft={draft} model={model} /> : null}
    </SideSheet>
  );
}

function PromptTestForm({ draft, model }: { draft: string; model: string }) {
  const ids = useId();
  const models = useModels(EMPTY_MODEL_FILTERS, 100);
  const ready = models.data?.pages.flatMap((page) => page.items) ?? [];
  const [modelId, setModelId] = useState(model.startsWith("router/") || ROUTES.has(model) ? "" : model);
  const [variants, setVariants] = useState<string[]>([draft.trim(), ""]);
  const [examples, setExamples] = useState("");
  const [check, setCheck] = useState<Check>("contains");
  const [budget, setBudget] = useState("0.10");
  const [maxTokens, setMaxTokens] = useState("512");
  const [judgeModel, setJudgeModel] = useState("");
  const [rubric, setRubric] = useState<(typeof PROMPT_TEST_RUBRICS)[number]>("correctness");
  const [problem, setProblem] = useState<string | null>(null);
  const test = useTestPrompts();

  const run = () => {
    const parsed = promptTestInputSchema.safeParse({
      modelId, variants, examples: parseExamples(examples), check, budgetUsd: Number(budget), maxTokens: Number(maxTokens),
      ...(check === "judge" && judgeModel ? { judge: { model: judgeModel, rubric } } : {}),
    });
    if (!modelId) return setProblem("Choose a model to test.");
    if (!parsed.success) return setProblem(parsed.error.issues[0]?.message ?? "Check the form.");
    setProblem(null);
    test.mutate(parsed.data);
  };

  return (
    <div className="space-y-5">
      <div>
        <label htmlFor={`${ids}-model`} className="mb-1.5 block type-label-large text-on-surface-variant">Model</label>
        <select
          id={`${ids}-model`}
          value={modelId}
          onChange={(event) => setModelId(event.target.value)}
          className="h-12 w-full rounded-field border border-outline bg-surface px-3 type-body-large text-on-surface outline-none focus:border-primary"
        >
          <option value="">{models.isLoading ? "Loading models…" : "Choose a ready model"}</option>
          {modelId && !ready.some((entry) => entry.id === modelId) ? <option value={modelId}>{modelId}</option> : null}
          {ready.map((entry) => <option key={entry.id} value={entry.id}>{entry.id}</option>)}
        </select>
        <p className="mt-1 type-label-medium text-on-surface-variant">The cheapest ready provider option is pinned, with no fallbacks.</p>
      </div>

      <fieldset className="space-y-3">
        <legend className="type-label-large text-on-surface-variant">Variants</legend>
        <p className="type-label-medium text-on-surface-variant">
          Put {"{{input}}"} where each example goes. Without it, the example is added at the end. Variant 1 is the original.
        </p>
        {variants.map((variant, index) => (
          <div key={index} className="flex items-start gap-2">
            <div className="min-w-0 flex-1">
              <label htmlFor={`${ids}-variant-${index}`} className="mb-1 block type-label-medium text-on-surface-variant">
                {index === 0 ? "Variant 1 (original)" : `Variant ${index + 1}`}
              </label>
              <textarea
                id={`${ids}-variant-${index}`}
                rows={3}
                value={variant}
                onChange={(event) => setVariants((prev) => prev.map((entry, at) => (at === index ? event.target.value : entry)))}
                className="m3-scroll w-full resize-y rounded-field border border-outline bg-surface px-3 py-2 type-body-large text-on-surface outline-none focus:border-primary"
              />
            </div>
            {index >= 2 ? (
              <IconButton
                icon="delete"
                size="sm"
                label={`Remove variant ${index + 1}`}
                className="mt-6"
                onClick={() => setVariants((prev) => prev.filter((_, at) => at !== index))}
              />
            ) : null}
          </div>
        ))}
        {variants.length < 4 ? (
          <Button variant="text" size="sm" icon="add" onClick={() => setVariants((prev) => [...prev, ""])}>
            Add variant
          </Button>
        ) : null}
      </fieldset>

      <div>
        <label htmlFor={`${ids}-examples`} className="mb-1.5 block type-label-large text-on-surface-variant">Examples</label>
        <textarea
          id={`${ids}-examples`}
          rows={5}
          value={examples}
          onChange={(event) => setExamples(event.target.value)}
          placeholder={"France => Paris\nJapan => Tokyo"}
          aria-describedby={`${ids}-examples-help`}
          className="m3-scroll w-full resize-y rounded-field border border-outline bg-surface px-3 py-2 type-body-large text-on-surface outline-none focus:border-primary"
        />
        <p id={`${ids}-examples-help`} className="mt-1 type-label-medium text-on-surface-variant">
          One per line: input =&gt; expected answer. Up to 10 examples and {MAX_PROMPT_TEST_CALLS} calls in total.
          {check === "judge" ? " With an AI grader, the expected answer is its reference: a model answer, or what a good one must say." : ""}
        </p>
      </div>

      <fieldset>
        <legend className="mb-1.5 type-label-large text-on-surface-variant">Pass when</legend>
        <div className="space-y-1">
          {CHECKS.map((option) => (
            <label key={option.value} className="flex min-h-12 cursor-pointer items-center gap-3 rounded-lg px-2 hover:bg-on-surface/8">
              <input
                type="radio"
                name={`${ids}-check`}
                value={option.value}
                checked={check === option.value}
                onChange={() => setCheck(option.value)}
                className="h-5 w-5 accent-primary"
              />
              <span className="type-body-large text-on-surface">{option.label}</span>
            </label>
          ))}
        </div>
      </fieldset>

      {check === "judge" ? (
        <div className="space-y-4 rounded-lg border border-outline-variant p-3">
          <div>
            <label htmlFor={`${ids}-judge`} className="mb-1.5 block type-label-large text-on-surface-variant">AI grader</label>
            <select
              id={`${ids}-judge`}
              value={judgeModel}
              onChange={(event) => setJudgeModel(event.target.value)}
              aria-describedby={`${ids}-judge-help`}
              className="h-12 w-full rounded-field border border-outline bg-surface px-3 type-body-large text-on-surface outline-none focus:border-primary"
            >
              <option value="">Choose a grader model</option>
              {ready.filter((entry) => entry.id !== modelId).map((entry) => <option key={entry.id} value={entry.id}>{entry.id}</option>)}
            </select>
            <p id={`${ids}-judge-help`} className="mt-1 type-label-medium text-on-surface-variant">
              It can&apos;t be the model being tested. Its calls count toward the spending limit. A small grader makes mistakes; read its reasons.
            </p>
          </div>
          <div>
            <label htmlFor={`${ids}-rubric`} className="mb-1.5 block type-label-large text-on-surface-variant">Grade for</label>
            <select
              id={`${ids}-rubric`}
              value={rubric}
              onChange={(event) => setRubric(event.target.value as (typeof PROMPT_TEST_RUBRICS)[number])}
              className="h-12 w-full rounded-field border border-outline bg-surface px-3 type-body-large text-on-surface outline-none focus:border-primary"
            >
              {PROMPT_TEST_RUBRICS.map((value) => <option key={value} value={value}>{RUBRIC_LABEL[value]}</option>)}
            </select>
          </div>
        </div>
      ) : null}

      <TextField
        label="Max tokens per answer"
        type="number"
        min={16}
        max={2048}
        value={maxTokens}
        onChange={(event) => setMaxTokens(event.target.value)}
        helper="Thinking models need room to reason before they answer."
      />

      <TextField
        label="Spending limit (USD)"
        type="number"
        min={0}
        step="0.01"
        value={budget}
        onChange={(event) => setBudget(event.target.value)}
        helper="Required. The test stops when it is reached. Local models cost nothing."
      />

      {problem || test.error ? (
        <p role="alert" className="type-body-medium text-error">{problem ?? test.error?.message}</p>
      ) : null}

      <Button onClick={run} loading={test.isPending} icon="play_arrow" className="w-full">
        Run test
      </Button>

      {test.data && test.variables ? (
        // Keyed by the run so a new test starts with a fresh save button.
        <PromptTestResults key={test.submittedAt} result={test.data} input={test.variables} />
      ) : null}
    </div>
  );
}

function PromptTestResults({ result, input }: { result: PromptTestResult; input: PromptTestInput }) {
  const headingId = useId();
  const best = bestVariant(result);
  const save = useCreateTaskSet();
  // Built from the input that produced these results, not the form, which may have changed since.
  const check = input.check;
  const saveTaskSet = () => {
    if (canSaveAsTaskSet(check)) save.mutate(taskSetFromPromptTest({ variants: input.variants, examples: input.examples, check }, best));
  };
  return (
    <section aria-labelledby={headingId} className="space-y-3 border-t border-outline-variant pt-4" aria-live="polite">
      <h3 id={headingId} className="type-title-medium text-on-surface">Results</h3>
      <p className="type-body-large text-on-surface">{result.summary}</p>
      {USE_MOCKS ? <p className="type-label-medium text-on-surface-variant">The demo model repeats each prompt back.</p> : null}
      <table className="w-full text-left">
        <thead className="type-label-medium text-on-surface-variant">
          <tr>
            <th scope="col" className="py-1 pr-2 font-normal">Variant</th>
            <th scope="col" className="py-1 pr-2 font-normal">Passed</th>
            <th scope="col" className="py-1 pr-2 font-normal">Likely range</th>
            <th scope="col" className="py-1 pr-2 font-normal">Cost</th>
            <th scope="col" className="py-1 font-normal">Compared with original</th>
          </tr>
        </thead>
        <tbody className="type-body-medium text-on-surface">
          {result.variants.map((variant) => (
            <tr key={variant.index} className="border-t border-outline-variant">
              <th scope="row" className="py-2 pr-2 font-normal">{variant.index === 0 ? "1 (original)" : variant.index + 1}</th>
              <td className="py-2 pr-2">
                {variant.passes}/{variant.completed}
                {variant.skipped ? <span className="text-on-surface-variant"> · {variant.skipped} skipped</span> : null}
              </td>
              <td className="py-2 pr-2">{variant.low === null || variant.high === null ? "—" : `${percent(variant.low)}–${percent(variant.high)}`}</td>
              <td className="py-2 pr-2">{formatCost(variant.costUsd)}</td>
              <td className="py-2">
                {variant.comparison ? (
                  <Badge tone={VERDICT[variant.comparison.verdict].tone}>{VERDICT[variant.comparison.verdict].label}</Badge>
                ) : "—"}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="type-label-medium text-on-surface-variant">
        {result.modelId} on {result.providerId} ·{" "}
        {result.spentUsd === 0 && result.estimatedCostUsd === 0
          ? "no cost"
          : `spent ${formatCost(result.spentUsd)} of an estimated ${formatCost(result.estimatedCostUsd)}`}.
        &ldquo;Clearly&rdquo; needs an exact McNemar test under 0.05 after Holm correction.
      </p>
      <details className="rounded-lg border border-outline-variant p-3">
        <summary className="cursor-pointer type-label-large text-on-surface">Show answers</summary>
        <ul className="mt-2 space-y-2">
          {result.items.map((item) => (
            <li key={`${item.variant}:${item.example}`} className="type-body-medium">
              <span className="type-label-medium text-on-surface-variant">
                Variant {item.variant + 1}, example {item.example + 1} ·{" "}
                {item.passed === null ? "not run" : item.passed ? "passed" : "failed"}
              </span>
              <p className="whitespace-pre-wrap break-words text-on-surface">{item.output || item.error}</p>
              {item.output && item.error ? <p className="type-body-medium text-error">{item.error}</p> : null}
              {item.rationale ? (
                <p className="type-body-medium text-on-surface-variant">Grader: {item.rationale}</p>
              ) : null}
            </li>
          ))}
        </ul>
      </details>

      <div className="rounded-lg border border-outline-variant p-3">
        <h4 className="type-title-small text-on-surface">Compare models on these examples</h4>
        {!canSaveAsTaskSet(check) ? (
          <p className="mt-1 type-body-medium text-on-surface-variant">
            Tests graded by an AI grader can&apos;t be saved as a task set yet. Benchmarks use a grader only in head-to-head mode.
          </p>
        ) : save.data ? (
          <>
            <p role="status" className="mt-1 type-body-medium text-on-surface">Saved as task set &ldquo;{save.data.name}&rdquo;.</p>
            <Link
              href={`/dashboard/benchmarks/new?suite=${encodeURIComponent(save.data.id)}`}
              className={buttonVariants({ variant: "tonal", size: "sm", className: "mt-2" })}
            >
              Benchmark models on it
            </Link>
          </>
        ) : (
          <>
            <p className="mt-1 type-body-medium text-on-surface-variant">
              Save your examples with variant {best + 1}{best === 0 ? ", the original," : ""}, which passed the most, as a task set.
              Then run it on several models in Benchmarks.
            </p>
            {save.error ? <p role="alert" className="mt-1 type-body-medium text-error">{save.error.message}</p> : null}
            <Button variant="text" size="sm" icon="playlist_add" className="mt-2" loading={save.isPending} onClick={saveTaskSet}>
              Save as task set
            </Button>
          </>
        )}
      </div>
    </section>
  );
}
