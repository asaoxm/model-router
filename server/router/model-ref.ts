import { GatewayError } from "../core/errors";

/**
 * Model id grammar: `author/slug[:variant...]`.
 *
 * Catalog variants (`:free`, `:extended`, `:thinking`, `:batch`) are separate
 * catalog entries, so at most one may appear and it must exist or the request
 * is a 404. Routing variants (`:nitro`, `:floor`, `:exacto`) may repeat; the
 * last one wins because it is the most recent instruction.
 *
 * `:online` is deprecated upstream in favor of the `openrouter:web_search`
 * server tool. It is rejected with a pointer, never silently ignored.
 */

export const CATALOG_VARIANTS = ["free", "extended", "thinking", "batch"] as const;
export type CatalogVariant = (typeof CATALOG_VARIANTS)[number];

export type RoutingSort = "price" | "throughput" | "latency" | "quality";

export interface ParsedModelRef {
  raw: string;
  /** Base id before any variant, for example `anthropic/claude-sonnet-4`. */
  baseId: string;
  catalogVariant: CatalogVariant | null;
  sort: RoutingSort | null;
  /** Variants in the order they appeared, for the decision trace. */
  variants: string[];
  /** The catalog id to look up, with the catalog variant re-appended. */
  catalogId: string;
}

const ROUTING_VARIANTS: Record<string, RoutingSort> = {
  nitro: "throughput",
  floor: "price",
  exacto: "quality",
};

export function parseModelRef(raw: string): ParsedModelRef {
  const input = raw.trim();
  if (!input) throw GatewayError.badRequest("A model id is required.", "model");

  const [baseId, ...variants] = input.split(":");
  if (!baseId) throw GatewayError.badRequest("A model id is required.", "model");
  if (!baseId.includes("/")) {
    throw GatewayError.badRequest(
      `Model id "${baseId}" must look like author/slug, for example openai/gpt-5.`,
      "model",
    );
  }
  if (variants.some((variant) => variant === "")) {
    throw GatewayError.badRequest(`Model id "${input}" has an empty variant.`, "model");
  }

  let catalogVariant: CatalogVariant | null = null;
  let sort: RoutingSort | null = null;

  for (const variant of variants) {
    if ((CATALOG_VARIANTS as readonly string[]).includes(variant)) {
      if (catalogVariant) {
        throw GatewayError.badRequest(
          `A model id may have at most one catalog variant; got :${catalogVariant} and :${variant}.`,
          "model",
        );
      }
      catalogVariant = variant as CatalogVariant;
      continue;
    }
    if (variant in ROUTING_VARIANTS) {
      // Last sorting variant wins.
      sort = ROUTING_VARIANTS[variant]!;
      continue;
    }
    if (variant === "online") {
      throw GatewayError.badRequest(
        ":online is deprecated. Use the openrouter:web_search server tool instead.",
        "model",
      );
    }
    throw GatewayError.badRequest(`Unknown model variant :${variant}.`, "model");
  }

  return {
    raw: input,
    baseId,
    catalogVariant,
    sort,
    variants,
    catalogId: catalogVariant ? `${baseId}:${catalogVariant}` : baseId,
  };
}
