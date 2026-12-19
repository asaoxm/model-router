import type { CatalogEndpoint } from "./schema";

/**
 * The endpoint a provider-pinned request is priced at: the provider's
 * cheapest active endpoint for the model, else its cheapest of any status.
 * Null when the provider does not serve the model.
 */
export function pinnedEndpoint(endpoints: readonly CatalogEndpoint[], providerId: string): CatalogEndpoint | null {
  const own = endpoints.filter((endpoint) => endpoint.providerId === providerId);
  const pool = own.some((endpoint) => endpoint.status === "active") ? own.filter((endpoint) => endpoint.status === "active") : own;
  const cost = (endpoint: CatalogEndpoint) => endpoint.pricing.promptPico + endpoint.pricing.completionPico;
  return [...pool].sort((a, b) => cost(a) - cost(b) || a.id.localeCompare(b.id))[0] ?? null;
}
