import type { CatalogIndex } from "../catalog/index";
import type { ProfileIndex } from "../research/index";
import { defaultPolicy, type PolicyConfig } from "./policy";

export const POLICY_STYLES = ["balanced", "cheapest", "fastest", "quality"] as const;
export type PolicyStyle = typeof POLICY_STYLES[number];
const TASKS = ["code", "math", "reasoning", "knowledge", "summarization", "general"] as const;

export function generateStaticPolicy(
  catalog: CatalogIndex, available: ReadonlySet<string>, style: PolicyStyle, profiles?: ProfileIndex,
): { policy: PolicyConfig; explanations: string[] } {
  const policy = defaultPolicy();
  const options = catalog.listModels().flatMap((model) => {
    const profile = profiles?.get(model.id);
    const status = model.research?.facts.status ?? profile?.lifecycleStatus;
    if (status === "retired" || status === "deprecated" || !model.modalities.input.includes("text") || !model.modalities.output.includes("text")) return [];
    return catalog.getEndpoints(model.id).filter((endpoint) => endpoint.status === "active" && endpoint.contextLength > 0
      && !(endpoint.providerId === "openai" && /^(?:gpt-realtime|.*(?:-transcribe|-tts)(?:-|$))/.test(endpoint.upstreamModelId))
      && available.has(endpoint.providerId) && (endpoint.local || endpoint.pricing.promptPico || endpoint.pricing.completionPico
        || endpoint.pricing.requestPico || model.id.endsWith(":free"))).map((endpoint) => ({
      model, profile, endpoint, price: endpoint.pricing.promptPico * 1_000 + endpoint.pricing.completionPico * 512 + (endpoint.pricing.requestPico ?? 0),
    }));
  });
  if (!options.length) throw new Error("No priced and configured chat endpoint is available for policy generation.");
  const explanations: string[] = [];
  for (const task of TASKS) {
    const category = task === "general" ? "general-chat" : task;
    const ranked = options.map((option) => {
      const { model, profile, price } = option;
      const score = model.research?.scores[category];
      const observation = category === "code" ? model.research?.codeObservation : undefined;
      const [affinity, evidence] = score ? [score.lower, 2] : observation ? [observation.percent / 100, 2]
        : profile?.categories[category] ?? [0, 0];
      const published = model.research?.facts.throughput_tps_public;
      const throughput = typeof published === "number" ? published : null;
      const utility = style === "cheapest" ? -price : style === "fastest" ? throughput ?? -1
        : affinity + evidence / 8 - (style === "balanced" ? 0.1 * Math.log1p(price / 1_000_000_000) : 0);
      return { ...option, affinity, evidence, utility, throughput,
        basis: score ? "independent affinity lower bound" : observation?.benchmark ?? (evidence ? "research profile affinity" : "no comparable evidence") };
    });
    const hasEvidence = ranked.some((option) => option.evidence > 0);
    const ordered = ranked.filter((option) => !hasEvidence || option.evidence > 0)
      .sort((a, b) => b.utility - a.utility || b.evidence - a.evidence || b.affinity - a.affinity || a.price - b.price
        || a.model.id.localeCompare(b.model.id) || a.endpoint.id.localeCompare(b.endpoint.id));
    const selected = [];
    const seen = new Set<string>();
    for (const option of ordered) {
      if (seen.has(option.model.id)) continue;
      seen.add(option.model.id);
      selected.push(option);
      if (selected.length === 3) break;
    }
    policy.rules.push({ name: `research-${task}`, when: { taskType: [task], hasImages: false }, use: { chain: selected.map((row) => row.model.id) } });
    for (const row of selected) {
      explanations.push(`${task}: ${row.model.id} via ${row.endpoint.providerId} — evidence ${"DCBA"[row.evidence]} (${row.basis}); tier ${row.model.sizeClass ?? row.profile?.tier ?? "unknown"}${style === "fastest" ? `; throughput ${row.throughput ?? "unknown"}` : ""}`);
    }
  }
  policy.virtual["router/rules"] = { ...policy.virtual["router/rules"], rules: ["vision", ...TASKS.map((task) => `research-${task}`)] };
  return { policy, explanations };
}
