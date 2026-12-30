/**
 * Who makes a model, and which catalog ids are the same model. The catalog lists one model under many
 * ids: resold (`runware/deepseek-v4.1-flash-latest`), dated, faster or cheaper to run, or changed by others.
 */
import type { CatalogEndpoint } from "../catalog/schema";

const MAKER_ALIASES: Readonly<Record<string, string>> = {
  "z-ai": "zhipuai", zai: "zhipuai", "x-ai": "xai", qwen: "alibaba", "deepseek-ai": "deepseek", mistralai: "mistral", moonshot: "moonshotai", "meta-llama": "meta",
};
/** The maker sells its own models under another provider id. */
const MAKER_SHOPS: Readonly<Record<string, string>> = { zhipuai: "zai" };
/** Provider ids under which a maker sells its own models. */
export const ownShops = (maker: string): string[] => [...(MAKER_SHOPS[maker] ? [MAKER_SHOPS[maker]] : []), maker];
const BY_NAME: readonly [RegExp, string][] = [
  [/^claude/, "anthropic"], [/^(?:chat)?gpt|^o[1-9](?:$|-)|^codex/, "openai"], [/^(?:gemini|gemma)/, "google"], [/^grok/, "xai"],
  [/^deepseek/, "deepseek"], [/^glm/, "zhipuai"], [/^(?:qwen|qwq)/, "alibaba"], [/^kimi/, "moonshotai"], [/^(?:mistral|ministral|devstral|codestral|magistral)/, "mistral"],
  [/^llama/, "meta"],
];

/** The name decides first: `runware/deepseek-…` is DeepSeek's model, whoever resells it. */
export function makerOf(modelId: string): string {
  const [author, ...rest] = modelId.toLowerCase().replace(/^~/, "").split("/");
  const name = rest.at(-1) ?? author!;
  const known = BY_NAME.find(([pattern]) => pattern.test(name))?.[1];
  return known ?? MAKER_ALIASES[author!] ?? (rest.length ? author! : "");
}

/** One key for every id of the same model. A date, a resale or a speed setting does not make a new model; a size or a version does. */
export function modelGroup(modelId: string): string {
  return modelId.toLowerCase().split("/").at(-1)!
    .replace(/[:@].*$/, "")
    .replace(/[\s_.]+/g, "-")
    .replace(/-(?:latest|economy|ultrafast|ultra-fast|tee|fp8|fp16|bf16|maas|flex|preview)(?=-|$)/g, "")
    .replace(/-(?:20\d{2}-?\d{2}-?\d{2}|2[3-9][01]\d[0-3]\d|[01]\d[0-3]\d|2[3-9][01]\d)(?=-|$)/g, "");
}

const MODIFIED = /(?:^|[-_/ ])(?:\w*abliterated|\w*uncensored\w*|\w*heretic|derestricted|unrestricted|\w*cyber(?:security)?|obliterated|roleplay|rp|nsfw|legal|medical|healthcare|security)(?=[-_:. /]|$)/i;

/** A copy that someone changed for one purpose, such as removing refusals. Not a general suggestion. */
export const isModifiedCopy = (modelId: string): boolean => MODIFIED.test(modelId);

/** `runware/deepseek-…`, an id without a maker, or a moving name such as `…-latest`. */
const isSecondHand = (modelId: string): boolean => {
  const [author, ...rest] = modelId.toLowerCase().split("/");
  return !rest.length || author!.startsWith("~") || (MAKER_ALIASES[author!] ?? author) !== makerOf(modelId) || /-latest(?:$|[:@-])/.test(modelId);
};

/** Of the ids of one model, those from its maker with a fixed name, or all of them when there is none. */
export function originalIds(modelIds: readonly string[]): string[] {
  const originals = modelIds.filter((id) => !isSecondHand(id));
  return originals.length ? originals : [...modelIds];
}

const free = ({ pricing }: CatalogEndpoint) => pricing.promptPico === 0 && pricing.completionPico === 0;

/**
 * The offer to show for a model that the user has no key for: the maker's own, else the middle-priced
 * one. The cheapest reseller would make every price look lower than most people would pay.
 */
export function usualOffer<T extends { modelId: string; endpoint: CatalogEndpoint }>(offers: readonly T[]): T {
  const maker = makerOf(offers[0]!.modelId);
  const shops = ownShops(maker);
  const paid = offers.filter(({ endpoint }) => !free(endpoint))
    .sort((a, b) => a.endpoint.pricing.completionPico - b.endpoint.pricing.completionPico || a.endpoint.id.localeCompare(b.endpoint.id));
  return shops.map((shop) => paid.find(({ endpoint }) => endpoint.providerId === shop)).find((offer) => offer !== undefined)
    ?? paid[Math.floor(paid.length / 2)] ?? offers[0]!;
}
