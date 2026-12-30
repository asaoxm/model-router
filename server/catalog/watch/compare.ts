/**
 * Decides what a newly fetched catalog may change. Normal news goes in by itself. Anything that could send a key to
 * another address, empty the catalog or move prices a lot is held back, and the old value stays in use.
 * Pure: the same catalogs, decisions and time give the same result.
 */
import { makerOf, ownShops } from "../../router/model-identity";
import type { CatalogEndpoint, CatalogSnapshot, Provider } from "../schema";

export type HeldKind = "everything" | "address" | "key" | "price";
export interface HeldChange {
  /** Holds the exact new value, so an answer never covers a later, different change. */
  id: string;
  about: string;
  kind: HeldKind;
  /** What it is about, in the words of the catalog. */
  subject: string;
  before: string;
  after: string;
  /** When it goes in by itself, or null when only a person may let it in. */
  usedFrom: number | null;
}

export interface UpdateRules {
  now: number;
  /** Answers given so far, by `HeldChange.id`. */
  decisions: Readonly<Record<string, boolean>>;
  /** When each kind of change to one thing was first seen, by `HeldChange.about`. */
  firstSeen: Readonly<Record<string, number>>;
  /** Providers the user has a key for. */
  configured: ReadonlySet<string>;
  /** Whether this computer has a value under that name. */
  hasSecret(name: string): boolean;
}

export interface UpdateResult { snapshot: CatalogSnapshot; held: HeldChange[]; blocked: boolean }

/** A normal week (24 to 30 December 2026) removed 1% of offers and 1% of models, and added 2% and 3%. */
export const LIMITS = { removedOffers: 0.05, removedModels: 0.1, added: 0.25, priceFactor: 3, waitMs: 2 * 86_400_000 } as const;

const share = (part: number, whole: number) => whole ? part / whole : 0;
const percent = (value: number) => `${Math.round(100 * value)}%`;
const usd = (pico: number) => `$${(pico / 1e6).toLocaleString("en", { maximumSignificantDigits: 3 })}`;
const priceText = ({ pricing }: CatalogEndpoint) => `${usd(pricing.promptPico)} in, ${usd(pricing.completionPico)} out per million tokens`;
const addressText = (provider: Provider) => `${provider.baseUrl} (key: ${provider.auth.envVar ?? "none"}, ${provider.auth.scheme})`;

function movedALot(before: number, after: number): boolean {
  if (before === after) return false;
  if (before === 0 || after === 0) return true;
  return Math.max(before, after) / Math.min(before, after) > LIMITS.priceFactor;
}

export function applyUpdate(current: CatalogSnapshot, fetched: CatalogSnapshot, rules: UpdateRules): UpdateResult {
  const held: HeldChange[] = [];
  /** True when the change may be used. */
  const allow = (kind: HeldKind, item: string, subject: string, before: string, after: string, waits = false): boolean => {
    const about = `${kind}|${item}`;
    const id = `${about}|${after}`;
    const answer = rules.decisions[id];
    if (answer !== undefined) return answer;
    const usedFrom = waits ? (rules.firstSeen[about] ?? rules.now) + LIMITS.waitMs : null;
    if (usedFrom !== null && rules.now >= usedFrom) return true;
    held.push({ id, about, kind, subject, before, after, usedFrom });
    return false;
  };

  const had = { offers: new Map(current.endpoints.map((entry) => [entry.id, entry])), models: new Set(current.models.map(({ id }) => id)) };
  const has = { offers: new Set(fetched.endpoints.map(({ id }) => id)), models: new Set(fetched.models.map(({ id }) => id)) };
  const lostOffers = share([...had.offers.keys()].filter((id) => !has.offers.has(id)).length, had.offers.size);
  const lostModels = share([...had.models].filter((id) => !has.models.has(id)).length, had.models.size);
  const newOffers = share([...has.offers].filter((id) => !had.offers.has(id)).length, had.offers.size);
  if (lostOffers > LIMITS.removedOffers || lostModels > LIMITS.removedModels || newOffers > LIMITS.added) {
    const after = `${percent(lostOffers)} of offers and ${percent(lostModels)} of models would go, and ${percent(newOffers)} would be new`;
    if (!allow("everything", fetched.version, "The whole list", `${current.counts.models} models`, after)) return { snapshot: current, held, blocked: true };
  }

  const oldProviders = new Map(current.providers.map((provider) => [provider.id, provider]));
  const usersOfKey = new Map<string, string[]>();
  for (const provider of current.providers) if (provider.auth.envVar) usersOfKey.set(provider.auth.envVar, [...(usersOfKey.get(provider.auth.envVar) ?? []), provider.name]);

  const providers = fetched.providers.flatMap((provider): Provider[] => {
    const old = oldProviders.get(provider.id);
    if (old) {
      const same = old.baseUrl === provider.baseUrl && old.kind === provider.kind && old.auth.envVar === provider.auth.envVar && old.auth.scheme === provider.auth.scheme;
      return [same || allow("address", provider.id, provider.name, addressText(old), addressText(provider)) ? provider : { ...provider, baseUrl: old.baseUrl, kind: old.kind, auth: old.auth, quirks: old.quirks }];
    }
    const secret = provider.auth.envVar;
    if (secret && (usersOfKey.has(secret) || rules.hasSecret(secret))) {
      const user = usersOfKey.get(secret)?.join(", ") ?? "a value on this computer";
      if (!allow("key", provider.id, provider.name, `${secret} belongs to ${user}`, `New provider at ${addressText(provider)}`)) return [];
    }
    return [provider];
  });

  const listed = new Set(providers.map(({ id }) => id));
  const endpoints = fetched.endpoints.filter(({ providerId }) => listed.has(providerId)).map((offer) => {
    const old = had.offers.get(offer.id);
    // A provider may point its name at another model. That is a new offer, not a new price.
    if (!old || old.modelId !== offer.modelId) return offer;
    if (!movedALot(old.pricing.promptPico, offer.pricing.promptPico) && !movedALot(old.pricing.completionPico, offer.pricing.completionPico)) return offer;
    // The user would pay this price, or most picks are based on it.
    const matters = rules.configured.has(offer.providerId) || ownShops(makerOf(offer.modelId)).includes(offer.providerId);
    return allow("price", offer.id, offer.id, priceText(old), priceText(offer), !matters) ? offer : { ...offer, pricing: old.pricing };
  });
  const offered = new Set(endpoints.map(({ modelId }) => modelId));
  const models = fetched.models.filter(({ id }) => offered.has(id));
  return { snapshot: { ...fetched, providers, models, endpoints, counts: { providers: providers.length, models: models.length, endpoints: endpoints.length } }, held, blocked: false };
}
