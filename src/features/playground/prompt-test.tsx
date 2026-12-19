"use client";

import { useId, useState } from "react";
import Link from "next/link";
import { Badge, Button, IconButton, SideSheet, TextField, buttonVariants } from "@/components/ui";
import { USE_MOCKS } from "@/lib/api/client";
import {
  EMPTY_MODEL_FILTERS, useCarryOver, useCreateTaskSet, useModels, usePromptTestLimits, useSavePromptVersions, useSuggestPrompts,
  useTestPrompts,
} from "@/lib/api/queries";
import {
  MAX_PROMPT_REPAIR_FAILURES, PROMPT_TEST_RUBRICS, WORKER_PROMPT_TEST_LIMITS, promptTestCalls, promptTestInputSchema,
  type PromptSuggestion, type PromptTestInput, type PromptTestResult,
} from "@/lib/api/schemas";
import { bestVariant, taskSetFromPromptTest, taskSetName } from "../../../server/prompts/prompt-task-set";
import { exampleLine, parseExampleFile, unescapeInput } from "./example-import";
import { ActivityExamples } from "./activity-examples";
import { formatCost } from "@/lib/utils/format";

const CHECKS = [
  { value: "contains", label: "Answer contains the expected text" },
  { value: "exact", label: "Answer is exactly the expected text" },
  { value: "regex", label: "Answer matches the expected pattern" },
  { value: "judge", label: "An AI grader judges it against the expected answer" },
  { value: "json", label: "Answer is JSON equal to the expected JSON" },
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
    return split < 0
      ? { input: unescapeInput(line.trim()), expected: "" }
      : { input: unescapeInput(line.slice(0, split).trim()), expected: line.slice(split + 2).trim() };
  });
}

type Limits = { maxVariants: number; maxCalls: number; maxExamples: number };

/** How many more versions fit, given this gateway's version cap and call limit. */
export function suggestionSlots(filled: number, exampleCount: number, limits: Limits = WORKER_PROMPT_TEST_LIMITS): number {
  const byCalls = Math.floor(limits.maxCalls / Math.max(1, exampleCount));
  return Math.max(0, Math.min(limits.maxVariants - 1, limits.maxVariants - filled, byCalls - filled));
}

/** "Written by qwen3.5:2b · weights 0689d440 · temperature 0, seed 0." */
export function editorLine(editor: PromptSuggestion["editor"]): string {
  if (!editor) return "";
  return ` Written by ${editor.model}${editor.digest ? ` · weights ${editor.digest.replace(/^sha256:/, "").slice(0, 8)}` : ""} · temperature ${editor.temperature}, seed ${editor.seed}.`;
}

/**
 * Which failed examples the editor sees, and which are held back to check the
 * fix on. Every other failure is held back, so a fix is scored on failures it
 * never saw. Needs at least two failures.
 */
export function splitFailures(failed: readonly number[]): { shown: number[]; held: number[] } | null {
  if (failed.length < 2) return null;
  const shown = failed.filter((_, at) => at % 2 === 0).slice(0, MAX_PROMPT_REPAIR_FAILURES);
  return { shown, held: failed.filter((index) => !shown.includes(index)) };
}

/** "1", "1 and 3", "1, 3 and 5": one-based example numbers. */
export function exampleList(indices: readonly number[]): string {
  const names = indices.map((index) => String(index + 1));
  return names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

export function PromptTestSheet({
  open,
  onOpenChange,
  draft,
  model,
  onApply,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  draft: string;
  /** The Playground's current model; used when it names a specific model. */
  model: string;
  /** Puts a winning version into the composer. */
  onApply?: (prompt: string) => void;
}) {
  return (
    <SideSheet
      open={open}
      onOpenChange={onOpenChange}
      width="wide"
      title="Improve prompt"
      description="Get improved versions of your prompt, score them on your own examples with one model, and keep the one that does clearly better."
    >
      {/* Remount per opening so the form starts from the current draft. */}
      {open ? <PromptTestForm draft={draft} model={model} onApply={onApply} /> : null}
    </SideSheet>
  );
}

function PromptTestForm({ draft, model, onApply }: { draft: string; model: string; onApply?: (prompt: string) => void }) {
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
  /** What each suggested version changed, by variant index, and the text it was suggested with. */
  const [suggested, setSuggested] = useState<Record<number, PromptSuggestion>>({});
  const [suggestNotes, setSuggestNotes] = useState<string[]>([]);
  /** The examples text when a fixed version was made; its seen indices point into it. */
  const [examplesAtFix, setExamplesAtFix] = useState<string | null>(null);
  const [screen, setScreen] = useState(false);
  const [importNotes, setImportNotes] = useState<string[]>([]);
  /** Each version's label when the test ran, for saving to history. */
  const [runLabels, setRunLabels] = useState<string[]>([]);
  const limitsQuery = usePromptTestLimits();
  const limits: Limits = limitsQuery.data ?? WORKER_PROMPT_TEST_LIMITS;
  const editors = limitsQuery.data?.editors ?? [];
  const [editorModel, setEditorModel] = useState("");
  const editor = editorModel || limitsQuery.data?.defaultEditor || "";
  const test = useTestPrompts();
  const suggest = useSuggestPrompts();
  const fix = useSuggestPrompts();

  const filled = variants.filter((variant) => variant.trim()).length;
  const exampleCount = parseExamples(examples).length;
  const slots = suggestionSlots(filled, exampleCount, limits);
  const canScreen = variants.length >= 3 && exampleCount >= 3;
  const plan = screen && canScreen ? "halving" as const : "all" as const;
  const suggestVersions = () => {
    if (!variants[0]?.trim()) return setProblem("Enter the prompt to improve in variant 1.");
    if (slots === 0) return setProblem("No room for more versions. Clear a variant or use fewer examples.");
    setProblem(null);
    suggest.mutate({ prompt: variants[0], check, slots, ...(editor && editors.length > 1 ? { editorModel: editor } : {}) }, {
      onSuccess: (result) => {
        // Keep the user's own versions; suggestions fill the empty slots after them.
        const kept = variants.filter((variant, index) => index === 0 || variant.trim());
        const next = [...kept, ...result.suggestions.map((suggestion) => suggestion.prompt)];
        const meta: Record<number, PromptSuggestion> = {};
        result.suggestions.forEach((suggestion, at) => { meta[kept.length + at] = suggestion; });
        setVariants(next.length >= 2 ? next : [...next, ""]);
        setSuggested(meta);
        setSuggestNotes(result.notes);
      },
    });
  };

  const seen = variants.map((_, index) => suggested[index]?.seen ?? []);
  const run = () => {
    const parsed = promptTestInputSchema.safeParse({
      modelId, variants, examples: parseExamples(examples), check, budgetUsd: Number(budget), maxTokens: Number(maxTokens),
      ...(check === "judge" && judgeModel ? { judge: { model: judgeModel, rubric } } : {}),
      ...(seen.some((indices) => indices.length) ? { seen } : {}),
      ...(plan === "halving" ? { plan } : {}),
    });
    if (!modelId) return setProblem("Choose a model to test.");
    if (examplesAtFix !== null && seen.some((indices) => indices.length) && examples !== examplesAtFix) {
      return setProblem("The examples changed after a version was fixed from them. Fix it again, or remove that version.");
    }
    if (!parsed.success) return setProblem(parsed.error.issues[0]?.message ?? "Check the form.");
    if (parsed.data.variants.length > limits.maxVariants) return setProblem(`This gateway tests at most ${limits.maxVariants} versions.`);
    if (parsed.data.examples.length > limits.maxExamples) return setProblem(`This gateway takes at most ${limits.maxExamples} examples.`);
    if (promptTestCalls(parsed.data) > limits.maxCalls) {
      return setProblem(`This test needs ${promptTestCalls(parsed.data)} calls; this gateway allows ${limits.maxCalls}. Use fewer versions or examples${plan === "all" && canScreen ? ", or screen first" : ""}.`);
    }
    setProblem(null);
    setRunLabels(variants.map((_, index) => (index === 0 ? "Variant 1 (original)" : `Variant ${index + 1}${suggested[index] ? ` · ${suggested[index].label}` : ""}`)));
    test.mutate(parsed.data);
  };

  /** Keeps the original and the last run's best other version, then adds a version fixed from failures. */
  const fixFromFailures = (result: PromptTestResult, input: PromptTestInput) => {
    const failed = result.items.filter((item) => item.variant === 0 && item.passed === false).map((item) => item.example);
    const split = splitFailures(failed);
    if (!split) return;
    const best = bestVariant(result);
    const kept = best === 0 ? [input.variants[0]!] : [input.variants[0]!, input.variants[best]!];
    const keptMeta: Record<number, PromptSuggestion> = {};
    const bestMeta = Object.entries(suggested).find(([, meta]) => meta.prompt === input.variants[best]);
    if (best !== 0 && bestMeta) keptMeta[1] = bestMeta[1];
    const room = suggestionSlots(kept.length, input.examples.length, limits);
    if (room === 0) return setProblem("No room for a fixed version. Use fewer examples.");
    setProblem(null);
    fix.mutate({
      prompt: input.variants[0]!, check: input.check, slots: room,
      ...(editor && editors.length > 1 ? { editorModel: editor } : {}),
      failures: split.shown.map((example) => ({
        example,
        input: input.examples[example]!.input,
        expected: input.examples[example]!.expected,
        output: result.items.find((item) => item.variant === 0 && item.example === example)?.output ?? "",
      })),
      examples: input.examples.map(({ input: text, expected }) => ({ input: text, expected })),
    }, {
      onSuccess: (fixed) => {
        const next = [...kept, ...fixed.suggestions.map((suggestion) => suggestion.prompt)];
        const meta = { ...keptMeta };
        fixed.suggestions.forEach((suggestion, at) => { meta[kept.length + at] = suggestion; });
        setVariants(next.length >= 2 ? next : [...next, ""]);
        setSuggested(meta);
        setSuggestNotes(fixed.notes);
        // The fix is checked on the examples of that run; keep the form on them.
        const text = input.examples.map(exampleLine).join("\n");
        setExamples(text);
        setExamplesAtFix(text);
      },
    });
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
                {suggested[index] ? ` · ${suggested[index].label}` : ""}
              </label>
              <textarea
                id={`${ids}-variant-${index}`}
                rows={3}
                value={variant}
                onChange={(event) => setVariants((prev) => prev.map((entry, at) => (at === index ? event.target.value : entry)))}
                aria-describedby={suggested[index] ? `${ids}-variant-${index}-changes` : undefined}
                className="m3-scroll w-full resize-y rounded-field border border-outline bg-surface px-3 py-2 type-body-large text-on-surface outline-none focus:border-primary"
              />
              {suggested[index] ? (
                <p id={`${ids}-variant-${index}-changes`} className="type-label-medium text-on-surface-variant">
                  {suggested[index].changes.join(" ")}
                  {suggested[index].seen?.length
                    ? ` Built from the failed answers to example${suggested[index].seen.length === 1 ? "" : "s"} ${exampleList(suggested[index].seen)}, so it is not scored on ${suggested[index].seen.length === 1 ? "it" : "them"}.`
                    : ""}
                  {editorLine(suggested[index].editor)}
                  {variant !== suggested[index].prompt ? " Edited by you." : ""}
                </p>
              ) : null}
            </div>
            {index >= 2 ? (
              <IconButton
                icon="delete"
                size="sm"
                label={`Remove variant ${index + 1}`}
                className="mt-6"
                onClick={() => {
                  setVariants((prev) => prev.filter((_, at) => at !== index));
                  // Later versions shift up by one; keep their notes with them.
                  setSuggested((prev) => Object.fromEntries(Object.entries(prev)
                    .filter(([at]) => Number(at) !== index)
                    .map(([at, meta]) => [Number(at) > index ? Number(at) - 1 : Number(at), meta])));
                }}
              />
            ) : null}
          </div>
        ))}
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="tonal" size="sm" icon="auto_fix_high" loading={suggest.isPending} onClick={suggestVersions}>
            Suggest versions
          </Button>
          {variants.length < limits.maxVariants ? (
            <Button variant="text" size="sm" icon="add" onClick={() => setVariants((prev) => [...prev, ""])}>
              Add variant
            </Button>
          ) : null}
        </div>
        <p className="type-label-medium text-on-surface-variant">
          Suggesting is free: the local prompt editor rewrites variant 1, and fixed edits suit your pass rule. Read and edit them before you run.
        </p>
        {editors.length > 1 ? (
          <div>
            <label htmlFor={`${ids}-editor`} className="mb-1.5 block type-label-large text-on-surface-variant">Editor model</label>
            <select
              id={`${ids}-editor`}
              value={editor}
              onChange={(event) => setEditorModel(event.target.value)}
              aria-describedby={`${ids}-editor-help`}
              className="h-12 w-full rounded-field border border-outline bg-surface px-3 type-body-large text-on-surface outline-none focus:border-primary"
            >
              {editors.map((entry) => <option key={entry.model} value={entry.model}>{entry.model}</option>)}
            </select>
            <p id={`${ids}-editor-help`} className="mt-1 type-label-medium text-on-surface-variant">
              A local Ollama model writes the rewrites and fixes. Larger models usually edit better and take longer.
            </p>
          </div>
        ) : null}
        {suggest.error ? <p role="alert" className="type-body-medium text-error">{suggest.error.message}</p> : null}
        {suggestNotes.length ? (
          <ul className="list-disc space-y-1 pl-5 type-label-medium text-on-surface-variant">
            {suggestNotes.map((note) => <li key={note}>{note}</li>)}
          </ul>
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
          One per line: input =&gt; expected answer. Up to {limits.maxExamples} examples and {limits.maxCalls} calls in total
          {limits.maxCalls < 200 ? "; the local gateway allows larger tests" : ""}.
          {check === "judge" ? " With an AI grader, the expected answer is its reference: a model answer, or what a good one must say." : ""}
          {check === "json" ? " Write each expected JSON object or array on one line." : ""}
          {" "}Write {"\\n"} for a line break in an input.
        </p>
        <label className={buttonVariants({ variant: "text", size: "sm", className: "mt-1 cursor-pointer focus-within:outline focus-within:outline-2 focus-within:outline-primary" })}>
          <span className="material-symbols-outlined" aria-hidden="true">upload_file</span>
          Import examples
          <input
            type="file"
            accept=".csv,.tsv,.jsonl,.ndjson,.json"
            className="sr-only"
            onChange={async (event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (!file) return;
              const imported = parseExampleFile(file.name, await file.text(), limits.maxExamples);
              if (imported.examples.length) setExamples(imported.examples.map(exampleLine).join("\n"));
              setImportNotes([
                imported.examples.length ? `Imported ${imported.examples.length} example${imported.examples.length === 1 ? "" : "s"} from ${file.name}.` : `No examples found in ${file.name}.`,
                ...imported.notes,
              ]);
            }}
          />
        </label>
        <p className="type-label-medium text-on-surface-variant">CSV or TSV with input and expected columns, JSONL, or a JSON array. The file stays in your browser.</p>
        <ActivityExamples
          onAdd={(lines, note) => {
            setExamples((current) => [current.trim(), ...lines].filter(Boolean).slice(0, limits.maxExamples).join("\n"));
            setImportNotes([note]);
          }}
        />
        {importNotes.length ? (
          <ul role="status" className="list-disc space-y-1 pl-5 type-label-medium text-on-surface-variant">
            {importNotes.map((note) => <li key={note}>{note}</li>)}
          </ul>
        ) : null}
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

      {canScreen ? (
        <label className="flex min-h-12 cursor-pointer items-start gap-3 rounded-lg px-2 py-2 hover:bg-on-surface/8">
          <input
            type="checkbox"
            checked={screen}
            onChange={(event) => setScreen(event.target.checked)}
            className="mt-0.5 h-5 w-5 accent-primary"
          />
          <span>
            <span className="block type-body-large text-on-surface">Screen versions first</span>
            <span className="block type-label-medium text-on-surface-variant">
              Every version runs on the first third of the examples; the original and the better half go on to the rest.
              Fewer calls, so more versions fit. The comparison uses only the examples after screening.
            </span>
          </span>
        </label>
      ) : null}

      {exampleCount ? (
        <p className="type-label-medium text-on-surface-variant">
          This test makes up to {promptTestCalls({ variants, examples: parseExamples(examples), seen, plan })} of {limits.maxCalls} calls
          {check === "judge" ? ", plus one grader call per answer" : ""}.
        </p>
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
        <PromptTestResults
          key={test.submittedAt}
          result={test.data}
          input={test.variables}
          onApply={onApply}
          onFix={() => fixFromFailures(test.data, test.variables)}
          fixing={fix.isPending}
          fixError={fix.error?.message ?? null}
          otherModels={ready.map((entry) => entry.id).filter((id) => id !== test.variables?.modelId)}
          labels={runLabels}
        />
      ) : null}
    </div>
  );
}

function PromptTestResults({ result, input, onApply, onFix, fixing, fixError, otherModels, labels }: {
  result: PromptTestResult;
  input: PromptTestInput;
  onApply?: (prompt: string) => void;
  onFix: () => void;
  fixing: boolean;
  fixError: string | null;
  /** Ready models other than the tested one, for the carry-over check. */
  otherModels: string[];
  /** The form's labels for each version when the test ran. */
  labels: string[];
}) {
  const failed = result.items.filter((item) => item.variant === 0 && item.passed === false).map((item) => item.example);
  const split = splitFailures(failed);
  const recommended = result.recommended ?? null;
  const winner = recommended === null ? undefined : input.variants[recommended];
  const headingId = useId();
  const best = bestVariant(result);
  const save = useCreateTaskSet();
  // Built from the input that produced these results, not the form, which may have changed since.
  const saveTaskSet = () => save.mutate(taskSetFromPromptTest(
    { variants: input.variants, examples: input.examples, check: input.check, judge: input.judge }, best));
  return (
    <section aria-labelledby={headingId} className="space-y-3 border-t border-outline-variant pt-4" aria-live="polite">
      <h3 id={headingId} className="type-title-medium text-on-surface">Results</h3>
      <p className="type-body-large text-on-surface">{result.summary}</p>
      {winner !== undefined && recommended !== null ? (
        <div className="rounded-lg bg-secondary-container p-3 text-on-secondary-container">
          <p className="type-title-small">Use variant {recommended + 1}</p>
          <p className="mt-1 whitespace-pre-wrap break-words type-body-medium">{winner}</p>
          {winner.includes("{{input}}") ? (
            <p className="mt-1 type-label-medium">Replace {"{{input}}"} with your own input before you send it.</p>
          ) : null}
          {onApply ? (
            <Button variant="tonal" size="sm" icon="edit_note" className="mt-2" onClick={() => onApply(winner)}>
              Use this version
            </Button>
          ) : null}
        </div>
      ) : null}
      {USE_MOCKS ? <p className="type-label-medium text-on-surface-variant">The demo model repeats each prompt back.</p> : null}
      {failed.length ? (
        <div className="rounded-lg border border-outline-variant p-3">
          <h4 className="type-title-small text-on-surface">Fix from failures</h4>
          <p className="mt-1 type-body-medium text-on-surface-variant">
            {split
              ? `The local editor reads the failed answers to example${split.shown.length === 1 ? "" : "s"} ${exampleList(split.shown)} and writes a version that avoids that kind of mistake. Example${split.held.length === 1 ? "" : "s"} ${exampleList(split.held)} ${split.held.length === 1 ? "is" : "are"} held back, so the next run checks the fix on failures it never saw. Free; run the test again to score it.`
              : "The original failed one example. A fix needs at least two failures: one to learn from and one to check it on."}
          </p>
          {fixError ? <p role="alert" className="mt-1 type-body-medium text-error">{fixError}</p> : null}
          {split ? (
            <Button variant="tonal" size="sm" icon="build" className="mt-2" loading={fixing} onClick={onFix}>
              Fix from failures
            </Button>
          ) : null}
        </div>
      ) : null}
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
                {variant.screening && !variant.screening.kept
                  ? <span className="text-on-surface-variant">Dropped after screening ({variant.screening.passes}/{variant.screening.completed})</span>
                  : `${variant.passes}/${variant.completed}`}
                {variant.skipped ? <span className="text-on-surface-variant"> · {variant.skipped} skipped</span> : null}
                {variant.excluded ? <span className="text-on-surface-variant"> · {variant.excluded} not scored</span> : null}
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
                {item.excluded === "dropped" ? "dropped" : item.excluded ? "not scored" : item.screening ? `screening · ${item.passed ? "passed" : item.passed === false ? "failed" : "not run"}` : item.passed === null ? "not run" : item.passed ? "passed" : "failed"}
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

      {recommended !== null && winner !== undefined ? (
        <CarryOverCheck input={input} version={recommended} otherModels={otherModels} />
      ) : null}

      <SaveToHistory result={result} input={input} labels={labels} />

      <div className="rounded-lg border border-outline-variant p-3">
        <h4 className="type-title-small text-on-surface">Compare models on these examples</h4>
        {save.data ? (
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
              {input.check === "judge" ? " The benchmark will ask for a grader model." : ""}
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

/** Re-tests the original and the recommended version on other models: a prompt tuned for one model may not help another. */
function CarryOverCheck({ input, version, otherModels }: { input: PromptTestInput; version: number; otherModels: string[] }) {
  const ids = useId();
  const [chosen, setChosen] = useState<string[]>([]);
  const check = useCarryOver();
  const run = () => check.mutate({
    models: chosen, original: input.variants[0]!, version: input.variants[version]!, examples: input.examples, check: input.check,
    ...(input.judge ? { judge: input.judge } : {}), maxTokens: input.maxTokens ?? 256, budgetUsd: input.budgetUsd,
    ...(input.seen?.[version]?.length ? { seen: input.seen[version] } : {}),
  });
  return (
    <div className="rounded-lg border border-outline-variant p-3">
      <h4 className="type-title-small text-on-surface">Check on other models</h4>
      <p className="mt-1 type-body-medium text-on-surface-variant">
        A prompt tuned for one model can hurt another. Run the original and variant {version + 1} on up to three other models,
        within your spending limit of {formatCost(input.budgetUsd)} for all of them.
      </p>
      <fieldset className="mt-2">
        <legend className="sr-only">Models to check</legend>
        <div className="max-h-48 space-y-1 overflow-y-auto m3-scroll">
          {otherModels.map((model) => (
            <label key={model} className="flex min-h-12 cursor-pointer items-center gap-3 rounded-lg px-2 hover:bg-on-surface/8">
              <input
                type="checkbox"
                checked={chosen.includes(model)}
                disabled={!chosen.includes(model) && chosen.length >= 3}
                onChange={(event) => setChosen((prev) => (event.target.checked ? [...prev, model] : prev.filter((entry) => entry !== model)))}
                className="h-5 w-5 accent-primary"
              />
              <span className="type-body-large text-on-surface">{model}</span>
            </label>
          ))}
        </div>
      </fieldset>
      {otherModels.length === 0 ? <p className="type-body-medium text-on-surface-variant">No other ready models. Add a provider key or start a local model.</p> : null}
      {check.error ? <p role="alert" className="mt-1 type-body-medium text-error">{check.error.message}</p> : null}
      <Button variant="tonal" size="sm" icon="compare_arrows" className="mt-2" loading={check.isPending} disabled={!chosen.length} onClick={run}>
        Check other models
      </Button>
      {check.data ? (
        <div className="mt-3 space-y-2" aria-live="polite">
          <p className="type-body-large text-on-surface">{check.data.summary}</p>
          <table className="w-full text-left" aria-describedby={`${ids}-carry-note`}>
            <thead className="type-label-medium text-on-surface-variant">
              <tr>
                <th scope="col" className="py-1 pr-2 font-normal">Model</th>
                <th scope="col" className="py-1 pr-2 font-normal">Original</th>
                <th scope="col" className="py-1 pr-2 font-normal">Variant {version + 1}</th>
                <th scope="col" className="py-1 font-normal">Compared</th>
              </tr>
            </thead>
            <tbody className="type-body-medium text-on-surface">
              {check.data.rows.map((row) => (
                <tr key={row.modelId} className="border-t border-outline-variant">
                  <th scope="row" className="py-2 pr-2 font-normal break-all">{row.modelId}</th>
                  <td className="py-2 pr-2">{row.original ? `${row.original.passes}/${row.original.completed}` : "—"}</td>
                  <td className="py-2 pr-2">{row.version ? `${row.version.passes}/${row.version.completed}` : "—"}</td>
                  <td className="py-2">
                    {row.comparison
                      ? <Badge tone={VERDICT[row.comparison.verdict].tone}>{VERDICT[row.comparison.verdict].label}</Badge>
                      : <span className="text-on-surface-variant">{row.note}</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <p id={`${ids}-carry-note`} className="type-label-medium text-on-surface-variant">
            Spent {formatCost(check.data.spentUsd)}. Each model is an exact test, corrected across the models checked.
          </p>
        </div>
      ) : null}
    </div>
  );
}

/** Saves every tested version with its score, under a name the user picks. */
function SaveToHistory({ result, input, labels }: { result: PromptTestResult; input: PromptTestInput; labels: string[] }) {
  const [family, setFamily] = useState(() => taskSetName(input.variants[0]!).replace(/^Prompt test: /, ""));
  const save = useSavePromptVersions();
  const submit = () => save.mutate({
    family,
    versions: result.variants.map((variant) => ({
      prompt: input.variants[variant.index]!,
      label: (labels[variant.index] ?? `Variant ${variant.index + 1}`).slice(0, 80),
      modelId: result.modelId,
      check: input.check,
      passes: variant.passes,
      completed: variant.completed,
      verdict: variant.comparison?.verdict ?? null,
      adjustedPValue: variant.comparison?.adjustedPValue ?? null,
      recommended: result.recommended === variant.index,
    })),
  });
  return (
    <div className="rounded-lg border border-outline-variant p-3">
      <h4 className="type-title-small text-on-surface">Keep these versions</h4>
      {save.data ? (
        <p role="status" className="mt-1 type-body-medium text-on-surface">
          Saved {save.data.versions.length} versions to &ldquo;{family}&rdquo;. Open them from More › Prompt history.
        </p>
      ) : (
        <>
          <p className="mt-1 type-body-medium text-on-surface-variant">
            Save every version with its score and model to your prompt history, to compare later runs and see what changed.
          </p>
          <TextField label="Prompt name" value={family} maxLength={80} onChange={(event) => setFamily(event.target.value)} />
          {save.error ? <p role="alert" className="mt-1 type-body-medium text-error">{save.error.message}</p> : null}
          <Button variant="text" size="sm" icon="history" className="mt-2" loading={save.isPending} disabled={!family.trim()} onClick={submit}>
            Save to history
          </Button>
        </>
      )}
    </div>
  );
}
