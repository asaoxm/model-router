"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import {
  Badge,
  Button,
  Card,
  Chip,
  EmptyState,
  Icon,
  SearchBar,
  Select,
  Skeleton,
  Stepper,
  Switch,
  TextField,
  useSnackbar,
} from "@/components/ui";
import { ErrorState } from "@/components/error-state";
import { PageHeader } from "@/components/page-header";
import {
  EMPTY_MODEL_FILTERS,
  useBenchDryRun,
  useBenchSuiteTasks,
  useBenchSuites,
  useCreateAndStartBenchRun,
  useModelEndpoints,
  useModels,
} from "@/lib/api/queries";
import type { BenchCandidate, BenchRunConfig, Model } from "@/lib/api/schemas";
import { useDebouncedValue } from "@/lib/hooks/use-debounced-value";
import { formatContext, formatCost, formatNumber, formatPrice } from "@/lib/utils/format";
import { ROUTER_CHOICES } from "./shared";
import { LOCAL_MODEL_PREFIX } from "@/lib/api/chat";

const STEPS = ["Task set", "Candidates", "Budget"] as const;
const MAX_CANDIDATES = 6;

interface SelectedModel {
  modelId: string;
  slug: string;
  providerId: string;
}

export function BenchmarkWizard() {
  const router = useRouter();
  const { show } = useSnackbar();
  const suites = useBenchSuites();
  const dryRun = useBenchDryRun();
  const create = useCreateAndStartBenchRun();

  const [step, setStep] = useState(0);
  const searchParams = useSearchParams();
  // A link such as "Benchmark models on it" from a prompt test preselects its task set.
  const [suiteId, setSuiteId] = useState(() => searchParams.get("suite") ?? "");
  const [models, setModels] = useState<SelectedModel[]>([]);
  const [routers, setRouters] = useState<string[]>([]);
  const [query, setQuery] = useState("");
  const [budget, setBudget] = useState("0.25");
  const [budgetTouched, setBudgetTouched] = useState(false);
  const [pairwise, setPairwise] = useState(false);
  // Matches Playground: small local thinking models often spend the whole output budget thinking.
  const [localThinking, setLocalThinking] = useState(false);
  const [judgeModel, setJudgeModel] = useState("openai/gpt-4o-mini");

  const debounced = useDebouncedValue(query, 250);
  const filters = useMemo(() => ({ ...EMPTY_MODEL_FILTERS, q: debounced, ready: true }), [debounced]);
  const catalog = useModels(filters);
  const rows = useMemo(() => catalog.data?.pages.flatMap((page) => page.items) ?? [], [catalog.data]);

  const candidates: BenchCandidate[] = useMemo(
    () => [
      ...models.map((model) => ({
        kind: "model" as const,
        modelId: model.modelId,
        ...(model.providerId ? { providerId: model.providerId } : {}),
      })),
      ...routers.map((routerId) => ({ kind: "router" as const, routerId })),
    ],
    [models, routers],
  );

  // Head-to-head needs exactly two candidates. Deriving the mode keeps the
  // request valid even if the candidate count changes after the switch is on.
  const headToHead = pairwise && models.length + routers.length === 2;
  // Task sets saved from a graded prompt test score each answer with an AI grader.
  const suiteTasks = useBenchSuiteTasks(suiteId);
  const setNeedsGrader = suiteTasks.data?.tasks.some((task) => task.scorer.kind === "judge") ?? false;
  const graderNeeded = headToHead || setNeedsGrader;
  const judgeConflict = graderNeeded && models.some((entry) => entry.modelId === judgeModel.trim());
  const suiteOptions = suites.data ?? [];
  const suiteRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const suite = suites.data?.find((entry) => entry.id === suiteId);
  const providerMissing = candidates.some((candidate) => candidate.kind === "model" && !candidate.providerId);
  const canContinue =
    step === 0
      ? Boolean(suiteId)
      : step === 1
        ? candidates.length > 0 &&
          !providerMissing &&
          (!graderNeeded || (judgeModel.trim().length > 0 && !judgeConflict))
        : true;

  const toggleModel = (model: Model) => {
    setModels((current) => {
      if (current.some((entry) => entry.modelId === model.id)) {
        return current.filter((entry) => entry.modelId !== model.id);
      }
      if (current.length + routers.length >= MAX_CANDIDATES) return current;
      return [...current, { modelId: model.id, slug: model.slug, providerId: "" }];
    });
  };

  const toggleRouter = (routerId: string) => {
    setRouters((current) => {
      if (current.includes(routerId)) return current.filter((entry) => entry !== routerId);
      if (models.length + current.length >= MAX_CANDIDATES) return current;
      return [...current, routerId];
    });
  };

  const hasLocal = candidates.some((candidate) => candidate.kind === "model" && candidate.modelId.startsWith(LOCAL_MODEL_PREFIX));

  const configFor = (budgetValue: number): BenchRunConfig => ({
    suiteId,
    sampleSeed: 0,
    candidates,
    pinProvider: true,
    temperature: 0,
    maxTokens: 1_024,
    localThinking: localThinking ? "on" : "off",
    repeats: 1,
    concurrency: 4,
    perProviderConcurrency: 2,
    budgetUsd: budgetValue,
    // Never send a head-to-head config the server would refuse: the mode needs
    // exactly two candidates and a grader that is not one of them.
    mode: headToHead && !judgeConflict ? "pairwise" : "score",
    ...(graderNeeded && !judgeConflict
      ? { judge: { model: judgeModel.trim(), rubricId: "correctness", allowCandidateJudge: false } }
      : {}),
  });

  const continueFromCandidates = () => {
    if (!suite) return;
    dryRun.mutate(configFor(Number(budget) || 0.25), {
      onSuccess: (result) => {
        if (!budgetTouched) setBudget(result.defaultBudgetUsd.toFixed(2));
        setStep(2);
      },
      onError: (error) => show({ message: error.message }),
    });
  };

  /** Roving focus for the radio group: arrows move selection and focus together. */
  const onSuiteKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (suiteOptions.length === 0) return;
    const key = event.key;
    if (!["ArrowDown", "ArrowRight", "ArrowUp", "ArrowLeft", "Home", "End"].includes(key)) return;
    event.preventDefault();
    const last = suiteOptions.length - 1;
    const next =
      key === "Home"
        ? 0
        : key === "End"
          ? last
          : key === "ArrowDown" || key === "ArrowRight"
            ? index === last
              ? 0
              : index + 1
            : index === 0
              ? last
              : index - 1;
    const option = suiteOptions[next];
    if (!option) return;
    setSuiteId(option.id);
    suiteRefs.current[next]?.focus();
  };

  const start = () => {
    const value = Number(budget);
    if (!Number.isFinite(value) || value <= 0) {
      show({ message: "Enter a spending limit above zero." });
      return;
    }
    create.mutate(configFor(value), {
      onSuccess: (run) => router.push(`/dashboard/benchmarks/${run.id}`),
      onError: (error) => show({ message: error.message }),
    });
  };

  return (
    <div className="mx-auto max-w-[760px]">
      <PageHeader
        description="Compare models and routing styles on the same tasks. Your spending limit is enforced by the gateway."
        actions={
          <Link href="/dashboard/benchmarks">
            <Button variant="text" icon="arrow_back">
              All benchmarks
            </Button>
          </Link>
        }
      />

      <Stepper steps={[...STEPS]} current={step} className="mb-5" />

      <Card>
        {step === 0 ? (
          <section aria-labelledby="wizard-suite">
            <h2 id="wizard-suite" className="type-title-large text-on-surface">
              Choose a task set
            </h2>
            <p className="mt-1 type-body-medium text-on-surface-variant">
              Every candidate answers the same tasks, so the comparison stays paired.
            </p>

            {suites.isError ? (
              <ErrorState error={suites.error} onRetry={() => void suites.refetch()} title="Couldn't load task sets" />
            ) : suites.isLoading ? (
              <div className="mt-4 space-y-2">
                <Skeleton className="h-20" />
                <Skeleton className="h-20" />
              </div>
            ) : (suites.data ?? []).length === 0 ? (
              <EmptyState
                icon="checklist"
                title="No task sets yet"
                description="The built-in smoke set is created on first start. Restart the server if this stays empty."
              />
            ) : (
              <div className="mt-4 space-y-2" role="radiogroup" aria-label="Task set">
                {suiteOptions.map((entry, index) => {
                  const selected = entry.id === suiteId;
                  return (
                    <div key={entry.id}>
                      <button
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        tabIndex={selected || (!suiteOptions.some((option) => option.id === suiteId) && index === 0) ? 0 : -1}
                        ref={(node) => {
                          suiteRefs.current[index] = node;
                        }}
                        onKeyDown={(event) => onSuiteKeyDown(event, index)}
                        onClick={() => setSuiteId(entry.id)}
                        className={`flex w-full items-start gap-3 rounded-card border p-4 text-left transition-colors ${
                          selected
                            ? "border-primary bg-primary/8"
                            : "border-outline-variant hover:bg-surface-container-high/70"
                        }`}
                      >
                        <span
                          className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full border ${
                            selected ? "border-primary bg-primary text-on-primary" : "border-outline"
                          }`}
                          aria-hidden="true"
                        >
                          {selected ? <Icon name="check" size={14} /> : null}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="flex flex-wrap items-center gap-2">
                            <span className="type-title-medium text-on-surface">{entry.name}</span>
                            <Badge tone="neutral">{formatNumber(entry.taskCount)} tasks</Badge>
                            <Badge tone="neutral">{entry.source}</Badge>
                          </span>
                          <span className="mt-1 block type-body-medium text-on-surface-variant">{entry.description}</span>
                          {entry.license ? (
                            <span className="mt-1 block type-label-medium text-on-surface-variant">
                              {entry.license}
                              {entry.attribution ? ` · ${entry.attribution}` : ""}
                            </span>
                          ) : null}
                        </span>
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        ) : step === 1 ? (
          <section aria-labelledby="wizard-candidates">
            <h2 id="wizard-candidates" className="type-title-large text-on-surface">
              Pick what to compare
            </h2>
            <p className="mt-1 type-body-medium text-on-surface-variant">
              Up to {MAX_CANDIDATES}. Models pin a provider so the serving stack cannot change mid-run.
            </p>

            {models.length + routers.length > 0 ? (
              <div className="mt-4 space-y-2">
                {models.map((model) => (
                  <SelectedModelRow
                    key={model.modelId}
                    entry={model}
                    onProvider={(providerId) =>
                      setModels((current) =>
                        current.map((item) => (item.modelId === model.modelId ? { ...item, providerId } : item)),
                      )
                    }
                    onRemove={() => toggleModel({ id: model.modelId, slug: model.slug } as Model)}
                  />
                ))}
                {routers.map((routerId) => (
                  <div key={routerId} className="flex items-center gap-2 rounded-card border border-outline-variant px-3 py-2">
                    <Icon name="route" size={18} className="text-on-surface-variant" />
                    <span className="min-w-0 flex-1 type-body-medium text-on-surface">{routerId}</span>
                    <Badge tone="primary">Router</Badge>
                    <Button variant="text" size="sm" icon="close" onClick={() => toggleRouter(routerId)}>
                      Remove
                    </Button>
                  </div>
                ))}
              </div>
            ) : null}

            <div className="mt-5">
              <p className="type-label-large text-on-surface-variant">Routing styles</p>
              <div className="mt-2 flex flex-wrap gap-2">
                {ROUTER_CHOICES.map((router) => (
                  <Chip key={router.id} selected={routers.includes(router.id)} onClick={() => toggleRouter(router.id)}>
                    {router.label}
                  </Chip>
                ))}
              </div>
            </div>

            <div className="mt-5">
              <SearchBar
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                onClear={() => setQuery("")}
                placeholder="Search ready models…"
                aria-label="Search models"
              />
            </div>

            {catalog.isError ? (
              <ErrorState error={catalog.error} onRetry={() => void catalog.refetch()} title="Couldn't load models" />
            ) : catalog.isLoading ? (
              <div className="mt-3 space-y-2">
                {[0, 1, 2].map((row) => (
                  <Skeleton key={row} className="h-14" />
                ))}
              </div>
            ) : (
              <ul className="mt-3 max-h-80 divide-y divide-outline-variant/60 overflow-y-auto rounded-card border border-outline-variant">
                {rows.map((model) => {
                  const selected = models.some((entry) => entry.modelId === model.id);
                  const full = models.length + routers.length >= MAX_CANDIDATES && !selected;
                  return (
                    <li key={model.id} className="flex items-center gap-3 px-3 py-2">
                      <div className="min-w-0 flex-1">
                        <p className="truncate type-body-medium text-on-surface">{model.slug}</p>
                        <p className="truncate type-label-medium text-on-surface-variant">
                          {model.author} · {model.providerCount} providers · {formatContext(model.contextWindow)} context ·{" "}
                          {formatPrice(model.inputPricePerMTok)} in / {formatPrice(model.outputPricePerMTok)} out per 1M
                        </p>
                      </div>
                      <Button
                        variant={selected ? "tonal" : "text"}
                        size="sm"
                        icon={selected ? "check" : "add"}
                        disabled={full}
                        onClick={() => toggleModel(model)}
                      >
                        {selected ? "Added" : "Add"}
                      </Button>
                    </li>
                  );
                })}
                {rows.length === 0 ? (
                  <li className="px-3 py-8 text-center type-body-medium text-on-surface-variant">
                    No ready models match that search.
                  </li>
                ) : null}
              </ul>
            )}
            {catalog.hasNextPage ? (
              <div className="mt-2 text-right">
                <Button variant="text" size="sm" onClick={() => void catalog.fetchNextPage()} loading={catalog.isFetchingNextPage}>
                  Load more
                </Button>
              </div>
            ) : null}
            {providerMissing ? (
              <p role="alert" className="mt-3 type-body-medium text-error">
                Choose a provider for every model before continuing.
              </p>
            ) : null}

            {hasLocal ? (
              <div className="mt-5 rounded-card border border-outline-variant px-4">
                <Switch
                  checked={localThinking}
                  onCheckedChange={setLocalThinking}
                  label="Let local models think first"
                  description="Off answers directly, as in Playground. On measures the thinking mode, which can use the whole token limit before replying."
                />
              </div>
            ) : null}

            <div className="mt-5 rounded-card border border-outline-variant px-4">
              <Switch
                checked={headToHead}
                onCheckedChange={setPairwise}
                disabled={candidates.length !== 2}
                label="Grade answers head to head"
                description={
                  candidates.length === 2
                    ? "An AI grader compares both answers in both orders and picks a winner per task. Judge cost counts toward the limit."
                    : "Add exactly two candidates to compare them head to head."
                }
              />
              {graderNeeded ? (
                <div className="pb-4">
                  {setNeedsGrader && !headToHead ? (
                    <p className="mb-3 type-body-medium text-on-surface">
                      This task set is graded by an AI grader, using each task&apos;s own rubric. Choose the grader.
                    </p>
                  ) : null}
                  <TextField
                    label="AI grader model"
                    value={judgeModel}
                    onChange={(event) => setJudgeModel(event.target.value)}
                    helper={
                      headToHead
                        ? "Graded at temperature 0 with the correctness rubric. It cannot be a candidate unless self-grading is allowed."
                        : "Graded at temperature 0. It cannot be a candidate. Its calls count toward the spending limit."
                    }
                    error={
                      judgeConflict
                        ? "That model is one of the candidates. Pick a different grader."
                        : judgeModel.trim()
                          ? undefined
                          : "Enter the model id used as the grader."
                    }
                  />
                </div>
              ) : null}
            </div>
          </section>
        ) : (
          <section aria-labelledby="wizard-budget">
            <h2 id="wizard-budget" className="type-title-large text-on-surface">
              Set the spending limit
            </h2>
            <p className="mt-1 type-body-medium text-on-surface-variant">
              The run stops when it reaches this hard limit; the estimate is only a guide.
            </p>

            <div className="mt-4 rounded-card bg-surface-container-lowest p-4">
              {dryRun.isPending ? (
                <div className="space-y-2">
                  <Skeleton className="h-5 w-48" />
                  <Skeleton className="h-4 w-64" />
                  <Skeleton className="h-4 w-56" />
                </div>
              ) : dryRun.data ? (
                <dl className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <dt className="type-label-medium text-on-surface-variant">Tasks × candidates</dt>
                    <dd className="type-title-medium text-on-surface">
                      {formatNumber(dryRun.data.estimate.tasks)} × {candidates.length}
                    </dd>
                  </div>
                  <div>
                    <dt className="type-label-medium text-on-surface-variant">Estimated cost</dt>
                    <dd className="type-title-medium text-on-surface">
                      about {formatCost(dryRun.data.estimate.estimatedUsd)}
                    </dd>
                  </div>
                  <div>
                    <dt className="type-label-medium text-on-surface-variant">Estimated time</dt>
                    <dd className="type-title-medium text-on-surface">about {dryRun.data.estimate.estimatedMinutes} min</dd>
                  </div>
                  <div>
                    <dt className="type-label-medium text-on-surface-variant">Requests</dt>
                    <dd className="type-title-medium text-on-surface">{formatNumber(dryRun.data.estimate.items)}</dd>
                  </div>
                </dl>
              ) : (
                <p className="type-body-medium text-on-surface-variant">The estimate was unavailable. You can still set a limit.</p>
              )}
              {dryRun.data?.estimate.caveats.map((caveat) => (
                <p key={caveat} className="mt-2 type-label-medium text-on-surface-variant">
                  {caveat}
                </p>
              ))}
            </div>

            <div className="mt-4 max-w-64">
              <TextField
                label="Spending limit (USD)"
                type="number"
                min={0.01}
                step={0.01}
                inputMode="decimal"
                value={budget}
                onChange={(event) => {
                  setBudgetTouched(true);
                  setBudget(event.target.value);
                }}
                helper="A run cannot start without one."
              />
            </div>

            <div className="mt-4">
              <p className="type-label-large text-on-surface-variant">Candidates</p>
              <ul className="mt-1 space-y-1">
                {candidates.map((candidate) => (
                  <li key={candidate.kind === "model" ? `m:${candidate.modelId}` : `r:${candidate.routerId}`} className="type-body-medium text-on-surface">
                    {candidate.kind === "model" ? candidate.modelId : candidate.routerId}
                    {candidate.kind === "model" && candidate.providerId ? (
                      <span className="text-on-surface-variant"> · {candidate.providerId}</span>
                    ) : null}
                  </li>
                ))}
              </ul>
            </div>
          </section>
        )}
      </Card>

      <div className="mt-4 flex items-center justify-between gap-3">
        <Button variant="text" icon="arrow_back" disabled={step === 0 || create.isPending} onClick={() => setStep((value) => value - 1)}>
          Back
        </Button>
        {step < 2 ? (
          <Button
            disabled={!canContinue}
            loading={dryRun.isPending && step === 1}
            onClick={() => (step === 0 ? setStep(1) : continueFromCandidates())}
          >
            Continue
          </Button>
        ) : (
          <Button loading={create.isPending} onClick={start}>
            Start benchmark
          </Button>
        )}
      </div>
    </div>
  );
}

function SelectedModelRow({
  entry,
  onProvider,
  onRemove,
}: {
  entry: SelectedModel;
  onProvider: (providerId: string) => void;
  onRemove: () => void;
}) {
  const endpoints = useModelEndpoints(entry.modelId);

  useEffect(() => {
    if (entry.providerId || !endpoints.data?.length) return;
    onProvider(endpoints.data[0]!.providerId);
  }, [endpoints.data, entry.providerId, onProvider]);

  const options = (endpoints.data ?? []).map((endpoint) => ({
    value: endpoint.providerId,
    label: `${endpoint.providerName} · ${formatPrice(endpoint.inputPricePerMTok)} in`,
  }));

  return (
    <div className="flex flex-wrap items-center gap-2 rounded-card border border-outline-variant px-3 py-2">
      <Icon name="grid_view" size={18} className="text-on-surface-variant" />
      <span className="min-w-0 flex-1 truncate type-body-medium text-on-surface">{entry.slug}</span>
      {endpoints.isLoading ? (
        <Skeleton className="h-9 w-40" />
      ) : options.length > 0 ? (
        <Select label="Provider" size="sm" value={entry.providerId} options={options} onValueChange={onProvider} />
      ) : (
        <Badge tone="warning">No provider</Badge>
      )}
      <Button variant="text" size="sm" icon="close" onClick={onRemove}>
        Remove
      </Button>
    </div>
  );
}
