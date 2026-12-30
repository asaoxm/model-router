"use client";

import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { bootstrapSession, signIn, signOut } from "@/lib/auth/session";
import { ApiError, USE_MOCKS, apiGet, apiSend, encodeId } from "./client";
import { catalogWorkflowSchema } from "../../../server/catalog/schema";
import {
  guideMeSchema, savedGuideTasksSchema, type GuideOutcome, type GuideTaskInput,
  accessKeySchema,
  catalogExportSchema,
  catalogWatchSchema,
  createdKeySchema,
  endpointSchema,
  localRuntimeSchema,
  modelPageSchema,
  modelSchema,
  policySchema,
  policyVersionSchema,
  providerSchema,
  providerTestSchema,
  requestPageSchema,
  requestSchema,
  sessionSchema,
  settingsSchema,
  statsSchema,
  statusSchema,
  traceSchema,
  smartRoutingSchema,
  promptOptimizationSchema,
  preferenceLabelSchema,
  promptSuggestResultSchema, promptTestLimitsSchema, promptCarryOverResultSchema, promptHistorySchema,
  type PromptCarryOverInput, type PromptVersionsInput,
  promptTestResultSchema,
  cascadeReportSchema,
  labelSummarySchema,
  benchClaimsSchema,
  benchComparisonSchema,
  benchDryRunSchema,
  benchExportSchema,
  benchItemPageSchema,
  benchReportSchema,
  benchRunDetailSchema,
  benchRunSchema,
  benchStepResultSchema,
  benchSuiteSchema,
  benchTaskSchema,
  type Access,
  type BenchRunConfig,
  type BenchRunDetail,
  type Model,
  type PromptOptimizationInput,
  type PromptSuggestInput,
  type PromptTestInput,
  type Policy,
  type RequestLog,
  type Settings,
  winnerEligibilitySchema,
  winnerRuleSchema,
  simulationResultSchema,
  bestOfGradeResultSchema,
  type BestOfGradeInput,
  type KeyPrivacy,
  type WinnerRuleInput,
  type WorkKind,
  driftStateSchema,
  type DriftScheduleInput,
} from "./schemas";
import { z } from "zod";
import type { taskSetFromPromptTest } from "../../../server/prompts/prompt-task-set";

export const queryKeys = {
  status: ["status"] as const,
  labelSummary: ["labels", "summary"] as const,
  session: ["session"] as const,
  stats: (range: string) => ["stats", range] as const,
  providers: ["providers"] as const,
  localRuntimes: ["providers", "local-detect"] as const,
  models: (filters: ModelFilters) => ["models", filters] as const,
  endpoints: (modelId: string) => ["models", modelId, "endpoints"] as const,
  policy: ["routing", "policy"] as const,
  versions: ["routing", "versions"] as const,
  requests: (filters: RequestFilters) => ["requests", filters] as const,
  request: (id: string) => ["requests", "detail", id] as const,
  keys: ["keys"] as const,
  settings: ["settings"] as const,
  benchSuites: ["bench", "suites"] as const,
  benchRuns: ["bench", "runs"] as const,
  benchClaims: (category: string, limit: number) => ["bench", "claims", category, limit] as const,
  benchRun: (id: string) => ["bench", "run", id] as const,
  benchItems: (id: string, filter: string, candidate: string) => ["bench", "items", id, filter, candidate] as const,
  benchCompare: (id: string, a: string, b: string) => ["bench", "compare", id, a, b] as const,
  benchReport: (id: string, router: string, baseline: string) => ["bench", "report", id, router, baseline] as const,
};

const retry = (count: number, error: unknown) =>
  error instanceof ApiError && error.status >= 500 && error.status !== 0 ? count < 2 : false;

export function useStatus() {
  return useQuery({
    queryKey: queryKeys.status,
    queryFn: ({ signal }) => apiGet("/status", statusSchema, signal),
    staleTime: 30_000,
    retry,
  });
}

export function useSession() {
  return useQuery({
    queryKey: queryKeys.session,
    // Silent bootstrap first: one refresh per page load when the access token
    // is only in memory and the reload lost it.
    queryFn: async ({ signal }) => {
      await bootstrapSession();
      return apiGet("/session", sessionSchema, signal);
    },
    staleTime: 10_000,
    retry,
  });
}

export function useLogin() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { email: string; password: string }) => signIn(input),
    onSuccess: () => {
      qc.setQueryData(queryKeys.session, { authenticated: true, authRequired: true });
      void qc.invalidateQueries();
    },
  });
}

export function useLogout() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => signOut(),
    onSuccess: () => {
      qc.setQueryData(queryKeys.session, { authenticated: false, authRequired: true });
      void qc.invalidateQueries();
    },
  });
}

export function useStats(range: "1h" | "24h" | "7d") {
  return useQuery({
    queryKey: queryKeys.stats(range),
    queryFn: ({ signal }) => apiGet(`/stats?range=${range}`, statsSchema, signal),
    retry,
  });
}

export function useProviders() {
  return useQuery({
    queryKey: queryKeys.providers,
    queryFn: ({ signal }) => apiGet("/providers", z.array(providerSchema), signal),
    retry,
  });
}

export function useLocalRuntimes() {
  return useQuery({
    queryKey: queryKeys.localRuntimes,
    queryFn: ({ signal }) => apiGet("/providers/local-detect", z.array(localRuntimeSchema), signal),
    retry,
  });
}

export function useTestProvider() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => apiSend("POST", `/providers/${encodeId(id)}/test`, {}, providerTestSchema),
    onSuccess: () => qc.invalidateQueries({ queryKey: queryKeys.providers }),
  });
}

export function useSaveProviderKey() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, key }: { id: string; key: string }) =>
      apiSend("PUT", `/providers/${encodeId(id)}/key`, { key }, z.object({ ok: z.boolean(), tail: z.string() })),
    onSuccess: () => qc.invalidateQueries({ queryKey: queryKeys.providers }),
  });
}

export interface ModelFilters {
  q: string;
  ready: boolean;
  free: boolean;
  tools: boolean;
  vision: boolean;
  reasoning: boolean;
  provider: string;
  sort: "relevance" | "price" | "context" | "newest";
}

export const EMPTY_MODEL_FILTERS: ModelFilters = {
  q: "",
  ready: true,
  free: false,
  tools: false,
  vision: false,
  reasoning: false,
  provider: "",
  sort: "relevance",
};

export function modelSearchParams(filters: ModelFilters): string {
  const params = new URLSearchParams();
  if (filters.q) params.set("q", filters.q);
  params.set("ready", filters.ready ? "1" : "0");
  if (filters.free) params.set("free", "1");
  if (filters.tools) params.set("tools", "1");
  if (filters.vision) params.set("vision", "1");
  if (filters.reasoning) params.set("reasoning", "1");
  if (filters.provider) params.set("provider", filters.provider);
  if (filters.sort !== "relevance") params.set("sort", filters.sort);
  return params.toString();
}

export function useCatalogExport() {
  return useMutation({
    mutationFn: () => apiGet("/catalog/export", catalogExportSchema),
  });
}

/* ------------------------------------------------------------------ */
/* Benchmarks                                                          */
/* ------------------------------------------------------------------ */

export function useBenchSuites() {
  return useQuery({
    queryKey: queryKeys.benchSuites,
    queryFn: ({ signal }) => apiGet("/bench/suites", z.array(benchSuiteSchema), signal),
    staleTime: 60_000,
    retry,
  });
}

/** Creates a task set from ready-made tasks (`POST /bench/suites`). */
export function useCreateTaskSet() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: ReturnType<typeof taskSetFromPromptTest>) => apiSend("POST", "/bench/suites", body, benchSuiteSchema),
    onSuccess: () => qc.invalidateQueries({ queryKey: queryKeys.benchSuites }),
  });
}

/** A task set with its tasks; used to see whether it needs an AI grader. */
export function useBenchSuiteTasks(id: string) {
  return useQuery({
    queryKey: [...queryKeys.benchSuites, id] as const,
    queryFn: ({ signal }) =>
      apiGet(`/bench/suites/${encodeId(id)}`, z.object({ suite: benchSuiteSchema, tasks: z.array(benchTaskSchema) }), signal),
    enabled: Boolean(id),
    staleTime: 60_000,
    retry,
  });
}

export function useBenchRuns() {
  return useQuery({
    queryKey: queryKeys.benchRuns,
    queryFn: ({ signal }) => apiGet("/bench/runs", z.array(benchRunSchema), signal),
    retry,
  });
}

/** "Do the claims hold?": research claims next to locally measured scores. */
export function useBenchClaims(category: string, limit = 100) {
  return useQuery({
    queryKey: queryKeys.benchClaims(category, limit),
    queryFn: ({ signal }) =>
      apiGet(`/bench/claims?category=${encodeURIComponent(category)}&limit=${limit}`, benchClaimsSchema, signal),
    retry,
  });
}

/** Poll while the run can still move, so progress and spend stay current. */
export function useBenchRun(id: string) {
  return useQuery({
    queryKey: queryKeys.benchRun(id),
    queryFn: ({ signal }) => apiGet(`/bench/runs/${encodeId(id)}`, benchRunDetailSchema, signal),
    enabled: Boolean(id),
    // Keep polling while the run can still move, then stop on its own.
    refetchInterval: (query) => {
      const status = query.state.data?.run.status;
      return status && status !== "running" && status !== "finalizing" ? false : 1_500;
    },
    retry,
  });
}

export function useBenchItems(id: string, filter: "all" | "wrong" | "errors", candidate = "") {
  return useQuery({
    queryKey: queryKeys.benchItems(id, filter, candidate),
    queryFn: ({ signal }) =>
      apiGet(
        `/bench/runs/${encodeId(id)}/items?filter=${filter}&limit=200${candidate ? `&candidate=${encodeURIComponent(candidate)}` : ""}`,
        benchItemPageSchema,
        signal,
      ),
    enabled: Boolean(id),
    retry,
  });
}

export function useBenchExport(id: string, enabled = true) {
  return useQuery({
    queryKey: ["bench", "export", id] as const,
    queryFn: ({ signal }) => apiGet(`/bench/runs/${encodeId(id)}/export?format=json`, benchExportSchema, signal),
    enabled: Boolean(id && enabled),
    retry,
  });
}

export function useBenchDryRun() {
  return useMutation({
    mutationFn: (config: BenchRunConfig) => apiSend("POST", "/bench/runs", { ...config, dryRun: true }, benchDryRunSchema),
  });
}

export function useCreateBenchRun() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (config: BenchRunConfig) => apiSend("POST", "/bench/runs", config, benchRunSchema),
    onSuccess: () => qc.invalidateQueries({ queryKey: queryKeys.benchRuns }),
  });
}

export function useCreateAndStartBenchRun() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (config: BenchRunConfig) => {
      const run = await apiSend("POST", "/bench/runs", config, benchRunSchema);
      if (run.status !== "ready") return run;
      return apiSend("POST", `/bench/runs/${encodeId(run.id)}/start`, {}, benchRunSchema);
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: queryKeys.benchRuns }),
  });
}

export function useStartBenchRun(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => apiSend("POST", `/bench/runs/${encodeId(id)}/start`, {}, benchRunSchema),
    onSuccess: (run) => {
      qc.setQueryData(queryKeys.benchRun(id), (previous: BenchRunDetail | undefined) =>
        previous ? { ...previous, run } : previous,
      );
      qc.invalidateQueries({ queryKey: queryKeys.benchRun(id) });
    },
  });
}

export function useStepBenchRun(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => apiSend("POST", `/bench/runs/${encodeId(id)}/step`, {}, benchStepResultSchema),
    onSuccess: (result) => {
      qc.setQueryData(queryKeys.benchRun(id), (previous: BenchRunDetail | undefined) =>
        previous ? { ...previous, run: result.run } : previous,
      );
      qc.invalidateQueries({ queryKey: queryKeys.benchRun(id) });
    },
  });
}

export function useBenchControl(id: string, action: "start" | "pause" | "resume" | "cancel" | "finalize") {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => apiSend("POST", `/bench/runs/${encodeId(id)}/${action}`, {}, benchRunSchema),
    onSuccess: () => qc.invalidateQueries({ queryKey: queryKeys.benchRun(id) }),
  });
}

export function useCloneBenchRun(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => apiSend("POST", `/bench/runs/${encodeId(id)}/clone`, {}, benchRunSchema),
    onSuccess: () => qc.invalidateQueries({ queryKey: queryKeys.benchRuns }),
  });
}

export function useBenchCompare(id: string, a: string, b: string, enabled = true) {
  return useQuery({
    queryKey: queryKeys.benchCompare(id, a, b),
    queryFn: () => apiSend("POST", `/bench/runs/${encodeId(id)}/compare`, { a, b }, benchComparisonSchema),
    enabled: Boolean(id && a && b && a !== b && enabled),
    retry,
  });
}

/** Cheap-first cascade replay; the server picks the cheapest model and the one that passed the most. */
export function useBenchCascade(id: string, enabled = true) {
  return useQuery({
    queryKey: ["bench", "cascade", id] as const,
    queryFn: ({ signal }) => apiGet(`/bench/runs/${encodeId(id)}/cascade`, cascadeReportSchema, signal),
    enabled: Boolean(id && enabled),
    retry: false,
  });
}

export function useBenchReport(id: string, router: string, baseline: string, enabled = true) {
  return useQuery({
    queryKey: queryKeys.benchReport(id, router, baseline),
    queryFn: () => apiSend("POST", `/bench/runs/${encodeId(id)}/report`, { router, baseline }, benchReportSchema),
    enabled: Boolean(id && router && baseline && router !== baseline && enabled),
    retry,
  });
}

export function useModels(filters: ModelFilters, limit = 60, enabled = true) {
  const query = modelSearchParams(filters);
  return useInfiniteQuery<{ items: Model[]; total: number; nextCursor: string | null }>({
    queryKey: queryKeys.models(filters),
    initialPageParam: "0",
    enabled,
    queryFn: ({ pageParam, signal }) =>
      apiGet(`/models?${query}${query ? "&" : ""}limit=${limit}&cursor=${pageParam}`, modelPageSchema, signal),
    getNextPageParam: (last) => last.nextCursor,
    retry,
  });
}

export function useModelSearch(q: string) {
  return useQuery({
    queryKey: ["models", "search", q] as const,
    queryFn: ({ signal }) =>
      apiGet(`/models?q=${encodeURIComponent(q)}&limit=6&ready=0`, modelPageSchema, signal),
    enabled: q.trim().length > 0,
    staleTime: 30_000,
    retry,
  });
}

export function useModelById(modelId: string | null) {
  return useQuery({
    queryKey: ["models", "by-id", modelId ?? ""] as const,
    queryFn: ({ signal }) => apiGet(`/models/${encodeId(modelId!)}`, modelSchema, signal),
    enabled: Boolean(modelId),
    retry,
  });
}

export function useModelEndpoints(modelId: string | null) {
  return useQuery({
    queryKey: queryKeys.endpoints(modelId ?? ""),
    queryFn: ({ signal }) => apiGet(`/models/${encodeId(modelId!)}/endpoints`, z.array(endpointSchema), signal),
    enabled: Boolean(modelId),
    retry,
  });
}

export function useTestModel() {
  return useMutation({
    mutationFn: (modelId: string) =>
      apiSend(
        "POST",
        `/models/${encodeId(modelId)}/test`,
        {},
        z.object({ ok: z.boolean(), latencyMs: z.number(), message: z.string() }),
      ),
  });
}

const LOCAL_POLICY_KEY = "mr.routing.policy.v1";
const LOCAL_POLICY_VERSIONS_KEY = "mr.routing.versions.v1";
const LOCAL_ROUTING_PROMPT_KEY = "mr.routing.prompt.v1";
const MAX_LOCAL_VERSIONS = 10;

export function readLocalRoutingPrompt(): string | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage.getItem(LOCAL_ROUTING_PROMPT_KEY);
  } catch {
    return null;
  }
}

export function writeLocalRoutingPrompt(prompt: string): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(LOCAL_ROUTING_PROMPT_KEY, prompt);
  } catch {
    // Ignore localStorage quota errors.
  }
}

export function readLocalPolicy(): Policy | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(LOCAL_POLICY_KEY);
    if (!raw) return null;
    const parsed = policySchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export function writeLocalPolicy(policy: Policy): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(LOCAL_POLICY_KEY, JSON.stringify(policy));
  } catch {
    // Storage full or unavailable; in-memory query cache still updates.
  }
}

export function readLocalPolicyVersions(): z.infer<typeof policyVersionSchema>[] | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(LOCAL_POLICY_VERSIONS_KEY);
    if (!raw) return null;
    const parsed = z.array(policyVersionSchema).safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export function recordLocalPolicyVersion(
  policy: Policy,
  note = "Saved in browser",
  samplePrompt?: string,
): void {
  if (typeof window === "undefined") return;
  try {
    const existing = readLocalPolicyVersions() ?? [];
    const promptValue = samplePrompt ?? readLocalRoutingPrompt() ?? undefined;
    const trimmedPrompt = promptValue?.trim();
    const entry: z.infer<typeof policyVersionSchema> = {
      id: `local_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      createdAt: policy.updatedAt || Date.now(),
      note: `${note} (${policy.preset})`,
      policy,
      ...(trimmedPrompt ? { samplePrompt: promptValue } : {}),
    };
    window.localStorage.setItem(
      LOCAL_POLICY_VERSIONS_KEY,
      JSON.stringify([entry, ...existing].slice(0, MAX_LOCAL_VERSIONS)),
    );
  } catch {
    // Ignore localStorage quota errors.
  }
}

export function usePolicy() {
  return useQuery({
    queryKey: queryKeys.policy,
    queryFn: async ({ signal }) => {
      const local = readLocalPolicy();
      if (local) return local;
      return apiGet("/routing/policy", policySchema, signal);
    },
    retry,
  });
}

export function useSavePolicy() {
  const qc = useQueryClient();
  return useMutation({
    mutationKey: ["routing", "save"],
    mutationFn: async (policy: Policy) => {
      const saved = await apiSend("PUT", "/routing/policy", policy, policySchema);
      writeLocalPolicy(saved);
      recordLocalPolicyVersion(saved);
      return saved;
    },
    onMutate: async (policy) => {
      await qc.cancelQueries({ queryKey: queryKeys.policy });
      const previous = qc.getQueryData<Policy>(queryKeys.policy);
      qc.setQueryData(queryKeys.policy, policy);
      return { previous };
    },
    onError: (_error, _policy, context) => {
      if (context?.previous) qc.setQueryData(queryKeys.policy, context.previous);
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.versions });
    },
  });
}

export function usePolicyVersions() {
  return useQuery({
    queryKey: queryKeys.versions,
    queryFn: async ({ signal }) => {
      const local = readLocalPolicyVersions();
      if (local && local.length > 0) return local;
      return apiGet("/routing/versions", z.array(policyVersionSchema), signal);
    },
    retry,
  });
}

export function useRestoreVersion() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => {
      const localVersions = readLocalPolicyVersions();
      const target = localVersions?.find((version) => version.id === id);
      if (target) {
        const restored = await apiSend("PUT", "/routing/policy", target.policy, policySchema);
        writeLocalPolicy(restored);
        if (target.samplePrompt !== undefined) writeLocalRoutingPrompt(target.samplePrompt);
        recordLocalPolicyVersion(restored, "Restored version", target.samplePrompt);
        return restored;
      }
      const restored = await apiSend("POST", "/routing/restore", { id }, policySchema);
      writeLocalPolicy(restored);
      recordLocalPolicyVersion(restored, "Restored version");
      return restored;
    },
    onSuccess: (policy) => {
      qc.setQueryData(queryKeys.policy, policy);
      void qc.invalidateQueries({ queryKey: queryKeys.versions });
    },
  });
}

export function useExplainRouting() {
  return useMutation({
    mutationFn: (input: { prompt: string; hasImage?: boolean; usesTools?: boolean }) =>
      apiSend("POST", "/routing/explain", input, traceSchema),
  });
}

export function useRecommendRouting() {
  return useMutation({
    mutationFn: (input: {
      prompt: string;
      inputModalities: string[];
      usesTools: boolean;
      structuredOutput: boolean;
      max_tokens?: number;
      work?: WorkKind;
      access?: Access[];
    }) => apiSend("POST", "/routing/recommend", input, smartRoutingSchema),
  });
}

export interface LabelDraft {
  id: string;
  prompt: string;
  candidates: Array<{ modelId: string; providerId?: string }>;
  winnerModelId: string;
}

/** Saves or replaces a Compare top 3 pick; the server keys it by turn id. */
export function useSaveLabel() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: LabelDraft) => apiSend("POST", "/labels", input, preferenceLabelSchema),
    onSuccess: () => client.invalidateQueries({ queryKey: queryKeys.labelSummary }),
  });
}

export function useDeleteLabel() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => apiSend("DELETE", `/labels/${encodeId(id)}`, undefined, z.object({ ok: z.boolean() })),
    onSuccess: () => client.invalidateQueries({ queryKey: queryKeys.labelSummary }),
  });
}

export function useLabelSummary(enabled = true) {
  return useQuery({
    queryKey: queryKeys.labelSummary,
    queryFn: ({ signal }) => apiGet("/labels/summary", labelSummarySchema, signal),
    enabled,
    retry,
  });
}

export function useTestPrompts() {
  return useMutation({
    mutationFn: (input: PromptTestInput) => apiSend("POST", "/prompts/test", input, promptTestResultSchema),
  });
}

/** This gateway's prompt test limits and local editor models. */
export function usePromptTestLimits() {
  return useQuery({
    queryKey: ["prompts", "limits"],
    queryFn: ({ signal }) => apiGet("/prompts/limits", promptTestLimitsSchema, signal),
    staleTime: 60_000,
  });
}

/** Does a winning version carry over to other models? One spending limit for all of them. */
export function useCarryOver() {
  return useMutation({
    mutationFn: (input: PromptCarryOverInput) => apiSend("POST", "/prompts/carry-over", input, promptCarryOverResultSchema),
  });
}

/** Saved prompt versions, newest first. */
export function usePromptHistory(enabled = true) {
  return useQuery({
    queryKey: ["prompts", "history"],
    queryFn: ({ signal }) => apiGet("/prompts/history", promptHistorySchema, signal),
    enabled,
  });
}

export function useSavePromptVersions() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: PromptVersionsInput) => apiSend("POST", "/prompts/history", input, promptHistorySchema),
    onSuccess: () => client.invalidateQueries({ queryKey: ["prompts", "history"] }),
  });
}

export function useDeletePromptVersion() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => apiSend("DELETE", `/prompts/history/${encodeId(id)}`, undefined, z.object({ ok: z.boolean() })),
    onSuccess: () => client.invalidateQueries({ queryKey: ["prompts", "history"] }),
  });
}

/** Improved versions of a prompt to score next. Free: only the local editor is called. */
export function useSuggestPrompts() {
  return useMutation({
    mutationFn: (input: PromptSuggestInput) => apiSend("POST", "/prompts/suggest", input, promptSuggestResultSchema),
  });
}

export function useOptimizePrompt() {
  return useMutation({
    mutationFn: (input: PromptOptimizationInput) => apiSend("POST", "/routing/optimize", input, promptOptimizationSchema),
  });
}

const GUIDE_ME = ["guide", "me"] as const;
const okSchema = z.object({ ok: z.literal(true) });

export function useGuideMe() {
  return useQuery({ queryKey: GUIDE_ME, queryFn: ({ signal }) => apiGet("/guide/me", guideMeSchema, signal), staleTime: 60_000, retry });
}

export function useSetGuideConsent() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (agreed: boolean) => apiSend("PUT", "/guide/consent", { agreed }, guideMeSchema),
    onSuccess: (me) => client.setQueryData(GUIDE_ME, me),
  });
}

/** Sent only after the person agreed; the server checks that again. */
export function useSaveGuideTask() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...task }: GuideTaskInput & { id: string }) => apiSend("PUT", `/guide/tasks/${encodeId(id)}`, task, okSchema),
    onSuccess: () => client.invalidateQueries({ queryKey: GUIDE_ME }),
  });
}

export function useSaveGuideOutcome() {
  return useMutation({
    mutationFn: ({ id, ...result }: GuideOutcome & { id: string }) => apiSend("PUT", `/guide/tasks/${encodeId(id)}/outcome`, result, okSchema),
  });
}

export const fetchGuideTasks = () => apiGet("/guide/tasks", savedGuideTasksSchema);

export function useClearGuideTasks() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: () => apiSend("DELETE", "/guide/tasks", undefined, okSchema),
    onSuccess: () => client.invalidateQueries({ queryKey: GUIDE_ME }),
  });
}

export function useCatalogWorkflows() {
  return useQuery({
    queryKey: ["catalog", "workflows"],
    queryFn: ({ signal }) => apiGet("/catalog/workflows", z.array(catalogWorkflowSchema), signal),
    enabled: !USE_MOCKS,
    staleTime: 300_000,
  });
}

export interface RequestFilters {
  range: "1h" | "24h" | "7d";
  status: "" | "ok" | "error";
  model: string;
  provider: string;
}

export const EMPTY_REQUEST_FILTERS: RequestFilters = { range: "24h", status: "", model: "", provider: "" };

export function useRequests(filters: RequestFilters, live = false) {
  const params = new URLSearchParams({ range: filters.range, limit: "50" });
  if (filters.status) params.set("status", filters.status);
  if (filters.model) params.set("model", filters.model);
  if (filters.provider) params.set("provider", filters.provider);
  return useInfiniteQuery<{ items: RequestLog[]; total: number; nextCursor: string | null }>({
    queryKey: [...queryKeys.requests(filters), live] as const,
    initialPageParam: "0",
    queryFn: ({ pageParam, signal }) => apiGet(`/requests?${params}&cursor=${pageParam}`, requestPageSchema, signal),
    getNextPageParam: (last) => last.nextCursor,
    refetchInterval: live ? 4000 : false,
    retry,
  });
}

export function useRequest(id: string | null) {
  return useQuery({
    queryKey: queryKeys.request(id ?? ""),
    queryFn: ({ signal }) => apiGet(`/requests/${encodeId(id!)}`, requestSchema, signal),
    enabled: Boolean(id),
    retry,
  });
}

export function useAccessKeys() {
  return useQuery({
    queryKey: queryKeys.keys,
    queryFn: ({ signal }) => apiGet("/keys", z.array(accessKeySchema), signal),
    retry,
  });
}

export function useCreateKey() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { name: string; note?: string; privacy?: KeyPrivacy; defaultRoute?: string | null; monthlyCapUsd?: number | null }) =>
      apiSend("POST", "/keys", input, createdKeySchema),
    onSuccess: () => qc.invalidateQueries({ queryKey: queryKeys.keys }),
  });
}

export function useRevokeKey() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => apiSend("DELETE", `/keys/${encodeId(id)}`, undefined, z.object({ ok: z.boolean() })),
    onMutate: async (id) => {
      await qc.cancelQueries({ queryKey: queryKeys.keys });
      const previous = qc.getQueryData(queryKeys.keys);
      qc.setQueryData(
        queryKeys.keys,
        (rows: Array<{ id: string }> | undefined) => rows?.filter((row) => row.id !== id),
      );
      return { previous };
    },
    onError: (_e, _id, context) => {
      if (context?.previous) qc.setQueryData(queryKeys.keys, context.previous);
    },
    onSettled: () => qc.invalidateQueries({ queryKey: queryKeys.keys }),
  });
}

export function useDeleteRequests() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => apiSend("DELETE", "/requests", undefined, z.object({ ok: z.boolean() })),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["requests"] });
      void qc.invalidateQueries({ queryKey: ["stats"] });
    },
  });
}

export function useSettings() {
  return useQuery({
    queryKey: queryKeys.settings,
    queryFn: ({ signal }) => apiGet("/settings", settingsSchema, signal),
    retry,
  });
}

export function useUpdateSettings() {
  const qc = useQueryClient();
  return useMutation({
    mutationKey: ["settings", "save"],
    mutationFn: (patch: Partial<Settings>) => apiSend("PUT", "/settings", patch, settingsSchema),
    onMutate: async (patch) => {
      await qc.cancelQueries({ queryKey: queryKeys.settings });
      const previous = qc.getQueryData<Settings>(queryKeys.settings);
      if (previous) qc.setQueryData(queryKeys.settings, { ...previous, ...patch });
      return { previous };
    },
    onError: (_e, _patch, context) => {
      if (context?.previous) qc.setQueryData(queryKeys.settings, context.previous);
    },
    onSettled: () => qc.invalidateQueries({ queryKey: queryKeys.settings }),
  });
}

export function useRefreshCatalog() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () =>
      apiSend(
        "POST",
        "/catalog/refresh",
        {},
        z.object({ catalogVersion: z.string(), catalogUpdatedAt: z.number(), size: z.number() }),
      ),
    // Prices, models and suggestions may all have changed.
    onSuccess: () => qc.invalidateQueries(),
    onError: () => qc.invalidateQueries({ queryKey: CATALOG_WATCH }),
  });
}

const CATALOG_WATCH = ["catalog-watch"] as const;

/** The daily check for new models. */
export function useCatalogWatch() {
  return useQuery({ queryKey: CATALOG_WATCH, queryFn: ({ signal }) => apiGet("/catalog/watch", catalogWatchSchema, signal), staleTime: 60_000, retry });
}

export function useAnswerCatalogChange() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { id: string; use: boolean }) => apiSend("POST", "/catalog/watch/decide", input, catalogWatchSchema),
    onSuccess: () => qc.invalidateQueries(),
  });
}

export function useCatalogWatchBack() {
  const qc = useQueryClient();
  return useMutation({ mutationFn: () => apiSend("POST", "/catalog/watch/back", {}, catalogWatchSchema), onSuccess: () => qc.invalidateQueries() });
}

export function useSetCatalogWatchAuto() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (on: boolean) => apiSend("POST", "/catalog/watch/auto", { on }, catalogWatchSchema),
    onSuccess: (status) => qc.setQueryData(CATALOG_WATCH, status),
  });
}

export function useSetMockRuntime() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (runtime: "local" | "worker") =>
      apiSend("POST", "/dev/runtime", { runtime }, z.object({ runtime: z.enum(["local", "worker"]) })),
    onSuccess: () => qc.invalidateQueries(),
  });
}

/** Whether a benchmark candidate is clearly better than every other one, so it may route a task type. */
export function useBenchWinner(runId: string, candidate: string, enabled = true) {
  return useQuery({
    queryKey: ["bench", "winner", runId, candidate] as const,
    queryFn: ({ signal }) => apiGet(`/bench/runs/${encodeId(runId)}/winner?candidate=${encodeURIComponent(candidate)}`, winnerEligibilitySchema, signal),
    enabled: Boolean(runId && candidate && enabled),
    retry,
  });
}

export function useWinnerRules() {
  return useQuery({
    queryKey: ["routing", "winner-rules"] as const,
    queryFn: ({ signal }) => apiGet("/routing/winner-rules", z.object({ rules: z.array(winnerRuleSchema) }), signal),
    retry,
  });
}

/** The user's approval of a routing rule from a benchmark winner; the server checks the evidence again. */
export function useCreateWinnerRule() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: WinnerRuleInput) =>
      apiSend("POST", "/routing/winner-rules", input, z.object({ rule: winnerRuleSchema, summary: z.string() })),
    onSuccess: () => client.invalidateQueries({ queryKey: ["routing", "winner-rules"] }),
  });
}

export function useDeleteWinnerRule() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => apiSend("DELETE", `/routing/winner-rules/${encodeId(id)}`, undefined, z.object({ ok: z.boolean() })),
    onSuccess: () => client.invalidateQueries({ queryKey: ["routing", "winner-rules"] }),
  });
}

/** Best of the compared answers by an AI grader that is none of them (decision 0042). */
export function useGradeAnswers() {
  return useMutation({
    mutationFn: (input: BestOfGradeInput) => apiSend("POST", "/playground/grade", input, bestOfGradeResultSchema),
  });
}

/** Replays recent requests under each routing preset; calls no model (decision 0040). */
export function useSimulateRouting() {
  return useMutation({
    mutationFn: (days: number) => apiSend("POST", "/routing/simulate", { days }, simulationResultSchema),
  });
}

/** Scheduled re-runs of finished benchmarks; the local gateway only. */
export function useDrift() {
  return useQuery({
    queryKey: ["bench", "drift"] as const,
    queryFn: ({ signal }) => apiGet("/bench/drift", driftStateSchema, signal),
    retry,
  });
}

export function useCreateDriftSchedule() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: DriftScheduleInput) =>
      apiSend("POST", "/bench/drift", input, z.object({ id: z.string(), nextAt: z.number() })),
    onSuccess: () => client.invalidateQueries({ queryKey: ["bench", "drift"] }),
  });
}

export function useDeleteDriftSchedule() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => apiSend("DELETE", `/bench/drift/${encodeId(id)}`, undefined, z.object({ ok: z.boolean() })),
    onSuccess: () => client.invalidateQueries({ queryKey: ["bench", "drift"] }),
  });
}
