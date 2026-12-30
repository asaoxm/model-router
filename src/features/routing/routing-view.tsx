"use client";

import { useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import YAML from "yaml";
import {
  Badge,
  Button,
  Card,
  Dialog,
  Icon,
  IconButton,
  Menu,
  SegmentedButton,
  Select,
  Skeleton,
  Switch,
  useSnackbar,
} from "@/components/ui";
import { ErrorState } from "@/components/error-state";
import { PageHeader } from "@/components/page-header";
import { YourPicks } from "./your-picks";
import { RoutingSimulator } from "./simulator";
import { RoutingTraceView } from "@/components/routing-trace";
import {
  EMPTY_MODEL_FILTERS,
  queryKeys,
  readLocalRoutingPrompt,
  recordLocalPolicyVersion,
  useExplainRouting,
  useRecommendRouting,
  useModels,
  usePolicy,
  usePolicyVersions,
  useRestoreVersion,
  useSavePolicy,
  writeLocalRoutingPrompt,
} from "@/lib/api/queries";
import { policySchema, type Condition, type Policy, type RoutingTarget, type WorkKind } from "@/lib/api/schemas";
import { CONDITION_LABELS, PRESET_TIERS, targetLabel } from "@/lib/routing/plan";
import { cn } from "@/lib/utils/cn";
import { formatRelativeTime } from "@/lib/utils/format";
import { YamlEditor } from "./yaml-editor";
import { USE_MOCKS } from "@/lib/api/client";
import { AccessPicker, useAccess } from "./picks";
import { RecommendationResult } from "./recommendation-result";

const PRESETS = [
  { id: "balanced", label: "Balanced", icon: "balance", description: "Good quality and cost for most requests." },
  { id: "cheapest", label: "Cheapest", icon: "savings", description: "Always pick the lowest price per token." },
  { id: "fastest", label: "Fastest", icon: "bolt", description: "Prefer the provider with the shortest latency." },
  {
    id: "best_quality",
    label: "Best quality",
    icon: "workspace_premium",
    description: "Send everything to the largest model.",
  },
] as const;

const CONDITION_OPTIONS = (Object.keys(CONDITION_LABELS) as Condition[]).map((condition) => ({
  value: condition,
  label: CONDITION_LABELS[condition],
}));

const BASE_TARGET_OPTIONS = [
  { value: "tier:small", label: "Small models" },
  { value: "tier:medium", label: "Medium models" },
  { value: "tier:large", label: "Large models" },
  { value: "chain:small,medium", label: "Small → Medium" },
  { value: "chain:medium,large", label: "Medium → Large" },
];

function targetToValue(target: RoutingTarget): string {
  if (target.kind === "tier") return `tier:${target.tier}`;
  if (target.kind === "chain") return `chain:${target.tiers.join(",")}`;
  return `model:${target.modelId}`;
}

function valueToTarget(value: string): RoutingTarget {
  const [kind, rest = ""] = value.split(":");
  if (kind === "chain") {
    return { kind: "chain", tiers: rest.split(",") as Array<"small" | "medium" | "large"> };
  }
  if (kind === "model") return { kind: "model", modelId: rest };
  return { kind: "tier", tier: (rest || "small") as "small" | "medium" | "large" };
}

function yamlFor(policy: Policy): string {
  return YAML.stringify(
    {
      preset: policy.preset,
      fallbacks: policy.fallbacks.map((fallback) => ({ label: fallback.label, target: fallback.target })),
      rules: policy.rules.map((rule) => ({ when: rule.when, target: rule.target })),
    },
    { lineWidth: 0 },
  );
}

export function RoutingView() {
  const qc = useQueryClient();
  const policy = usePolicy();
  const savePolicy = useSavePolicy();
  const versions = usePolicyVersions();
  const restore = useRestoreVersion();
  const explain = useExplainRouting();
  const recommend = useRecommendRouting();
  const models = useModels({ ...EMPTY_MODEL_FILTERS }, 40);
  const { show } = useSnackbar();

  const [advanced, setAdvanced] = useState(false);
  const [testOpen, setTestOpen] = useState(false);
  const [prompt, setPrompt] = useState("Summarize this error message in one sentence.");
  const [hasImage, setHasImage] = useState(false);
  const [hasVideo, setHasVideo] = useState(false);
  const [hasPdf, setHasPdf] = useState(false);
  const [hasAudio, setHasAudio] = useState(false);
  const [structuredOutput, setStructuredOutput] = useState(false);
  const [usesTools, setUsesTools] = useState(false);
  const [yamlDraft, setYamlDraft] = useState("");
  const [yamlError, setYamlError] = useState<string | null>(null);
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [access, setAccess] = useAccess();
  const preview = USE_MOCKS ? explain : recommend;

  function handleTestOpenChange(open: boolean) {
    setTestOpen(open);
    if (open) {
      const storedPrompt = readLocalRoutingPrompt();
      if (storedPrompt !== null) setPrompt(storedPrompt);
    } else {
      explain.reset();
      recommend.reset();
    }
  }

  function runPreview(work?: WorkKind) {
    const trimmed = prompt.trim();
    writeLocalRoutingPrompt(prompt);
    if (policy.data && trimmed && versions.data?.[0]?.samplePrompt?.trim() !== trimmed) {
      recordLocalPolicyVersion(policy.data, "Tested prompt", prompt);
      void qc.invalidateQueries({ queryKey: queryKeys.versions });
    }
    if (USE_MOCKS) {
      explain.mutate({ prompt, hasImage, usesTools });
    } else {
      const inputModalities = [
        ...(hasImage ? ["image"] : []), ...(hasVideo ? ["video"] : []),
        ...(hasPdf ? ["pdf"] : []), ...(hasAudio ? ["audio"] : []),
      ];
      recommend.mutate({ prompt, inputModalities, usesTools, structuredOutput, access, ...(work ? { work } : {}) });
    }
  }

  const modelOptions = useMemo(
    () =>
      (models.data?.pages[0]?.items ?? []).slice(0, 30).map((model) => ({
        value: `model:${model.id}`,
        label: model.slug,
      })),
    [models.data],
  );

  const targetOptions = useMemo(() => [...BASE_TARGET_OPTIONS, ...modelOptions], [modelOptions]);

  if (policy.isError) {
    return <ErrorState error={policy.error} onRetry={() => void policy.refetch()} title="Couldn't load routing" />;
  }

  if (policy.isLoading || !policy.data) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-8 w-64" />
        <Skeleton className="h-40" />
        <Skeleton className="h-48" />
      </div>
    );
  }

  const data = policy.data;

  const apply = (patch: Partial<Policy>, message = "Routing saved") => {
    const previous = policy.data;
    if (!previous) return;
    // The gateway stamps updatedAt; the client never invents a timestamp.
    const next: Policy = { ...previous, ...patch };
    savePolicy.mutate(next, {
      onSuccess: () =>
        show({
          message,
          actionLabel: "Undo",
          duration: 6,
          onAction: () => savePolicy.mutate(previous),
        }),
      onError: (error) => show({ message: error.message }),
    });
  };

  const choosePreset = (preset: Policy["preset"]) => {
    if (preset === "custom") {
      apply({ preset });
      return;
    }
    apply(
      {
        preset,
        fallbacks: PRESET_TIERS[preset].map((tier) => ({
          id: `${preset}-${tier}`,
          label: targetLabel({ kind: "tier", tier }),
          target: { kind: "tier", tier },
        })),
      },
      `Switched to ${PRESETS.find((item) => item.id === preset)?.label ?? preset}`,
    );
  };

  const updateFallback = (id: string, target: RoutingTarget) => {
    apply({
      preset: "custom",
      fallbacks: data.fallbacks.map((fallback) =>
        fallback.id === id ? { ...fallback, target, label: targetLabel(target) } : fallback,
      ),
    });
  };

  const moveFallback = (from: number, to: number) => {
    if (to < 0 || to >= data.fallbacks.length || from === to) return;
    const next = [...data.fallbacks];
    const [moved] = next.splice(from, 1);
    if (!moved) return;
    next.splice(to, 0, moved);
    apply({ preset: "custom", fallbacks: next }, "Order updated");
  };

  const removeFallback = (id: string) => {
    apply({ preset: "custom", fallbacks: data.fallbacks.filter((fallback) => fallback.id !== id) });
  };

  const addFallback = () => {
    apply({
      preset: "custom",
      fallbacks: [
        ...data.fallbacks,
        { id: crypto.randomUUID(), label: "Small models", target: { kind: "tier", tier: "small" } },
      ],
    });
  };

  const addRule = () => {
    apply({
      preset: "custom",
      rules: [
        ...data.rules,
        { id: crypto.randomUUID(), when: "image" as Condition, target: { kind: "tier", tier: "large" } },
      ],
    });
  };

  const updateRule = (id: string, patch: { when?: Condition; target?: RoutingTarget }) => {
    apply({
      preset: "custom",
      rules: data.rules.map((rule) => (rule.id === id ? { ...rule, ...patch } : rule)),
    });
  };

  const applyYaml = () => {
    try {
      const parsed = YAML.parse(yamlDraft) as {
        preset?: Policy["preset"];
        fallbacks?: Array<{ label?: string; target: RoutingTarget }>;
        rules?: Array<{ when: Condition; target: RoutingTarget }>;
      };
      if (!parsed || typeof parsed !== "object") throw new Error("The document is empty.");
      const fallbacks = (parsed.fallbacks ?? []).map((fallback, index) => ({
        id: `yaml-${index}`,
        label: fallback.label ?? targetLabel(fallback.target),
        target: fallback.target,
      }));
      const rules = (parsed.rules ?? []).map((rule, index) => ({ id: `yaml-rule-${index}`, ...rule }));
      const candidate = { preset: parsed.preset ?? "custom", fallbacks, rules };

      // Nothing invalid reaches the gateway: the same schema the API uses
      // validates the document before it is saved.
      const validated = policySchema.pick({ preset: true, fallbacks: true, rules: true }).safeParse(candidate);
      if (!validated.success) {
        const issue = validated.error.issues[0];
        throw new Error(`${issue?.path.join(".") || "config"}: ${issue?.message ?? "invalid value"}`);
      }

      apply({ ...validated.data, advancedYaml: yamlDraft }, "YAML applied");
      setYamlError(null);
    } catch (error) {
      setYamlError(error instanceof Error ? error.message : "That YAML could not be parsed.");
    }
  };

  return (
    <div className="space-y-5">
      <PageHeader
        description="Choose how requests are handled by default, and what happens when a provider fails."
        actions={
          <>
            <Button variant="tonal" icon="science" onClick={() => handleTestOpenChange(true)}>
              Test routing
            </Button>
            <Menu
              trigger={<IconButton icon="history" label="Routing history" />}
              items={(versions.data ?? []).slice(0, 10).map((version, index) => {
                const snippet = version.samplePrompt?.trim();
                const previewText = snippet
                  ? ` — "${snippet.length > 24 ? `${snippet.slice(0, 24)}…` : snippet}"`
                  : "";
                return {
                  label: `${formatRelativeTime(version.createdAt)} · ${version.note}${previewText}`,
                  icon: index === 0 ? "check" : "restore",
                  onSelect: () =>
                    restore.mutate(version.id, {
                      onSuccess: () => {
                        if (version.samplePrompt !== undefined) setPrompt(version.samplePrompt);
                        show({
                          message:
                            version.samplePrompt !== undefined
                              ? "Version and prompt restored"
                              : "Version restored",
                        });
                      },
                      onError: (error) => show({ message: error.message }),
                    }),
                };
              })}
            />
          </>
        }
      />

      <div className="flex flex-wrap items-center justify-between gap-2">
        <SegmentedButton
          label="Editor mode"
          value={advanced ? "advanced" : "simple"}
          onChange={(value) => {
            const next = value === "advanced";
            if (next) setYamlDraft(yamlFor(data));
            setAdvanced(next);
          }}
          options={[
            { value: "simple", label: "Simple", icon: "tune" },
            { value: "advanced", label: "Advanced", icon: "code" },
          ]}
        />
        {data.preset === "custom" ? <Badge tone="primary">Custom</Badge> : null}
      </div>

      {advanced ? (
        <Card>
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h2 className="type-title-medium text-on-surface">routing.config.yaml</h2>
              <p className="mt-0.5 type-body-medium text-on-surface-variant">
                Validated before saving. Invalid configs are never stored.
              </p>
            </div>
            <Button onClick={applyYaml} icon="save">
              Apply and save
            </Button>
          </div>
          <div className="mt-3">
            <YamlEditor value={yamlDraft} onChange={setYamlDraft} invalid={Boolean(yamlError)} />
          </div>
          {yamlError ? (
            <p className="mt-2 flex items-center gap-1 type-body-medium text-error">
              <Icon name="error" size={16} />
              {yamlError}
            </p>
          ) : (
            <p className="mt-2 type-label-medium text-on-surface-variant">
              Switching back to Simple keeps everything above; custom YAML keys you add here are preserved.
            </p>
          )}
        </Card>
      ) : (
        <>
          <section aria-labelledby="style-heading">
            <h2 id="style-heading" className="mb-2 type-title-medium text-on-surface">
              How should requests be handled by default?
            </h2>
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
              {PRESETS.map((preset) => {
                const active = data.preset === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => choosePreset(preset.id)}
                    className={cn(
                      "rounded-card border p-4 text-left transition-colors",
                      active
                        ? "border-primary bg-secondary-container"
                        : "border-outline-variant bg-surface-container-low hover:bg-surface-container-high",
                    )}
                  >
                    <div className="flex items-center gap-2">
                      <Icon name={preset.icon} size={20} className={active ? "text-on-secondary-container" : "text-on-surface-variant"} />
                      <span className="type-body-large text-on-surface">{preset.label}</span>
                      {active ? <Icon name="check_circle" size={18} className="ml-auto text-primary" /> : null}
                    </div>
                    <p className="mt-1.5 type-body-medium text-on-surface-variant">{preset.description}</p>
                  </button>
                );
              })}
            </div>
          </section>

          <Card>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="type-title-medium text-on-surface">If a model fails, try these in order</h2>
                <p className="mt-0.5 type-body-medium text-on-surface-variant">
                  The gateway walks this list until one provider answers.
                </p>
              </div>
              <Button size="sm" variant="tonal" icon="add" onClick={addFallback}>
                Add
              </Button>
            </div>

            {data.fallbacks.length === 0 ? (
              <p className="mt-4 type-body-medium text-on-surface-variant">No fallbacks. Add at least one.</p>
            ) : (
              <ol className="mt-3 space-y-1">
                {data.fallbacks.map((fallback, index) => (
                  <li
                    key={fallback.id}
                    draggable
                    onDragStart={() => setDragIndex(index)}
                    onDragOver={(event) => {
                      event.preventDefault();
                      if (dragIndex !== null && dragIndex !== index) {
                        moveFallback(dragIndex, index);
                        setDragIndex(index);
                      }
                    }}
                    onDragEnd={() => setDragIndex(null)}
                    className={cn(
                      "flex flex-wrap items-center gap-2 rounded-lg border border-transparent px-2 py-1.5 hover:border-outline-variant",
                      dragIndex === index && "border-primary bg-surface-container-high",
                    )}
                  >
                    <Icon name="drag_indicator" size={20} className="cursor-grab text-on-surface-variant" />
                    <span className="w-5 type-label-large text-on-surface-variant">{index + 1}</span>
                    <Select
                      size="sm"
                      label={`Fallback ${index + 1}`}
                      value={targetToValue(fallback.target)}
                      onValueChange={(value) => updateFallback(fallback.id, valueToTarget(value))}
                      options={targetOptions}
                      className="min-w-0 flex-1 sm:flex-none sm:min-w-52"
                    />
                    <div className="ml-auto flex items-center">
                      <IconButton
                        icon="arrow_upward"
                        size="sm"
                        label={`Move ${fallback.label} up`}
                        disabled={index === 0}
                        onClick={() => moveFallback(index, index - 1)}
                      />
                      <IconButton
                        icon="arrow_downward"
                        size="sm"
                        label={`Move ${fallback.label} down`}
                        disabled={index === data.fallbacks.length - 1}
                        onClick={() => moveFallback(index, index + 1)}
                      />
                      <IconButton
                        icon="delete"
                        size="sm"
                        label={`Remove ${fallback.label}`}
                        onClick={() => removeFallback(fallback.id)}
                      />
                    </div>
                  </li>
                ))}
              </ol>
            )}
          </Card>

          <Card>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="type-title-medium text-on-surface">Rules</h2>
                <p className="mt-0.5 type-body-medium text-on-surface-variant">
                  Rules run before the default order. Conditions are fixed so they stay predictable.
                </p>
              </div>
              <Button size="sm" variant="tonal" icon="add" onClick={addRule}>
                Add
              </Button>
            </div>

            {data.rules.length === 0 ? (
              <p className="mt-4 type-body-medium text-on-surface-variant">No rules. Every request follows the order above.</p>
            ) : (
              <ul className="mt-3 space-y-2">
                {data.rules.map((rule) => (
                  <li key={rule.id} className="flex flex-wrap items-center gap-2">
                    <span className="type-body-medium text-on-surface-variant">When</span>
                    <Select
                      size="sm"
                      label="Condition"
                      value={rule.when}
                      onValueChange={(value) => updateRule(rule.id, { when: value as Condition })}
                      options={CONDITION_OPTIONS}
                      className="w-full min-w-0 sm:w-auto sm:min-w-56"
                    />
                    <span className="type-body-medium text-on-surface-variant">use</span>
                    <Select
                      size="sm"
                      label="Target"
                      value={targetToValue(rule.target)}
                      onValueChange={(value) => updateRule(rule.id, { target: valueToTarget(value) })}
                      options={targetOptions}
                      className="min-w-0 flex-1 sm:flex-none sm:min-w-44"
                    />
                    <IconButton
                      icon="delete"
                      size="sm"
                      label="Remove rule"
                      className="ml-auto"
                      onClick={() => apply({ preset: "custom", rules: data.rules.filter((item) => item.id !== rule.id) })}
                    />
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </>
      )}

      <RoutingSimulator />

      <YourPicks />

      <Dialog
        open={testOpen}
        onOpenChange={handleTestOpenChange}
        title="Test routing"
        description="Shows the decision without calling any model."
        className="m3-scroll max-h-[calc(100dvh-48px)] max-w-[640px] overflow-y-auto"
      >
        <div className="space-y-4">
          <div>
            <label htmlFor="test-prompt" className="mb-1.5 block type-label-large text-on-surface-variant">
              Sample prompt
            </label>
            <textarea
              id="test-prompt"
              rows={3}
              value={prompt}
              onChange={(event) => {
                const value = event.target.value;
                setPrompt(value);
                writeLocalRoutingPrompt(value);
              }}
              className="m3-scroll w-full resize-y rounded-field border border-outline bg-surface px-3 py-2 type-body-large text-on-surface outline-none focus:border-primary"
            />
          </div>
          <Switch checked={hasImage} onCheckedChange={setHasImage} label="Has an image" />
          <Switch checked={usesTools} onCheckedChange={setUsesTools} label="Uses tools" />
          {!USE_MOCKS ? (
            <details>
              <summary className="cursor-pointer py-2 type-label-large text-primary">Other inputs and output requirements</summary>
              <div className="grid gap-2 pt-2 sm:grid-cols-2">
                <Switch checked={hasVideo} onCheckedChange={setHasVideo} label="Has a video" />
                <Switch checked={hasAudio} onCheckedChange={setHasAudio} label="Has audio" />
                <Switch checked={hasPdf} onCheckedChange={setHasPdf} label="Has a PDF" />
                <Switch checked={structuredOutput} onCheckedChange={setStructuredOutput} label="Requires structured JSON" />
              </div>
              <label className="mt-3 block space-y-1 type-label-medium text-on-surface-variant">
                <span>Detect input types from files</span>
                <input
                  type="file"
                  multiple
                  accept="image/*,video/*,audio/*,application/pdf,.pdf"
                  className="block max-w-full"
                  onChange={(event) => {
                    const files = [...(event.target.files ?? [])];
                    setHasImage(files.some((file) => file.type.startsWith("image/") || /\.(png|jpe?g|webp|gif)$/i.test(file.name)));
                    setHasVideo(files.some((file) => file.type.startsWith("video/") || /\.(mp4|mov|webm)$/i.test(file.name)));
                    setHasAudio(files.some((file) => file.type.startsWith("audio/") || /\.(mp3|wav|flac|m4a)$/i.test(file.name)));
                    setHasPdf(files.some((file) => file.type === "application/pdf" || /\.pdf$/i.test(file.name)));
                  }}
                />
                <span className="block">The preview uses file types only.</span>
              </label>
            </details>
          ) : null}
          {!USE_MOCKS ? <AccessPicker value={access} onChange={setAccess} /> : null}

          <div className="flex justify-end">
            <Button icon="play_arrow" loading={preview.isPending} disabled={!prompt.trim()} onClick={() => runPreview()}>
              Run
            </Button>
          </div>
          {preview.isPending ? (
            <div
              className="space-y-3 border-t border-outline-variant pt-4"
              aria-busy="true"
              aria-label="Analyzing routing decision"
            >
              <div className="space-y-2 rounded-card border border-outline-variant bg-surface-container-low p-4">
                <div className="flex items-center justify-between gap-3">
                  <Skeleton className="h-5 w-44" />
                  <Skeleton className="h-6 w-20 rounded-pill" />
                </div>
                <Skeleton className="h-4 w-full" />
                <Skeleton className="h-4 w-3/4" />
              </div>
              <div className="space-y-2">
                <Skeleton className="h-14 w-full rounded-card" />
                <Skeleton className="h-14 w-full rounded-card" />
                <Skeleton className="h-14 w-full rounded-card" />
              </div>
            </div>
          ) : preview.isError ? (
            <ErrorState error={preview.error} onRetry={() => runPreview()} />
          ) : recommend.data && !USE_MOCKS ? (
            <RecommendationResult result={recommend.data} onWorkChange={runPreview} />
          ) : explain.data && USE_MOCKS ? (
            <div className="border-t border-outline-variant pt-4">
              <RoutingTraceView trace={explain.data} />
            </div>
          ) : (
            <p className="type-body-medium text-on-surface-variant">
              Run a prompt to compare eligible models and see why they fit.
            </p>
          )}
        </div>
      </Dialog>
    </div>
  );
}
