/** Which models we would suggest for a few usual tasks, to see whether a new list changes that. */
import type { SmartRoutingResult } from "../../../src/lib/api/schemas";
import type { Clock } from "../../core/clock";
import { createCatalogApi, type RoutingDeps } from "../../gateway/catalog-api";

export const USUAL_TASKS: Readonly<Record<string, object>> = {
  "everyday questions": { prompt: "What should I check before I buy a used bicycle?", work: "chat" },
  "writing": { prompt: "Write a friendly 150-word email that invites my team to a farewell lunch on Friday.", work: "chat" },
  "maths": { prompt: "Prove that the sum of the first n odd numbers is n squared, and explain each step.", work: "chat" },
  "pictures": { prompt: "Describe what is wrong in this photo of a circuit board.", work: "chat", inputModalities: ["image"] },
  "coding": { prompt: "The login page logs users out after a minute. Find the cause, fix it and add a test.", work: "agent" },
};

export async function usualSuggestions(routing: RoutingDeps, clock: Clock): Promise<Record<string, string[]>> {
  const api = createCatalogApi({ routing, clock });
  const found: Record<string, string[]> = {};
  for (const [task, body] of Object.entries(USUAL_TASKS)) {
    const response = await api.request("/admin/api/routing/recommend", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    if (!response.ok) continue;
    const { picks } = await response.json() as SmartRoutingResult;
    found[task] = picks.flatMap(({ kind, option }) => kind !== "free" && option ? [option.modelId] : []);
  }
  return found;
}
