/**
 * Per-key rules (decision 0041). Hard constraints applied before routing, so
 * no preset, learned ranking or cascade can step outside them.
 */
import type { AccessKey } from "../../src/lib/api/schemas";
import { GatewayError } from "../core/errors";
import type { RouteRequest } from "../router/stages";

/** Model names that mean "let the router decide": a key's default route replaces them. */
export const AUTO_MODELS: ReadonlySet<string> = new Set(["auto", "router/auto"]);

export interface KeyRuled {
  model: string;
  provider?: RouteRequest["provider"];
}

export function applyKeyRules(
  request: KeyRuled,
  key: AccessKey | null,
  localProviderIds: readonly string[],
): KeyRuled {
  if (!key) return request;
  const model = key.defaultRoute && AUTO_MODELS.has(request.model) ? key.defaultRoute : request.model;
  const provider = request.provider ? { ...request.provider } : {};

  if (key.privacy === "zdr") provider.zdr = true;
  if (key.privacy === "local") {
    const allowed = provider.only ? provider.only.filter((id) => localProviderIds.includes(id)) : [...localProviderIds];
    if (allowed.length === 0) {
      throw GatewayError.forbidden("This access key may use local models only, and none of the requested providers is local.");
    }
    provider.only = allowed;
  }

  const changed = key.privacy === "zdr" || key.privacy === "local" || request.provider !== undefined;
  return { model, ...(changed ? { provider } : {}) };
}
