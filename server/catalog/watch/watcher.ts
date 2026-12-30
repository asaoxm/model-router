/**
 * Keeps the catalog current: reads the public lists once a day, decides what may change (./compare), places new
 * models, and swaps the running catalog. A failed or strange source leaves everything as it was.
 */
import type { CatalogWatchStatus } from "../../../src/lib/api/schemas";
import type { Clock } from "../../core/clock";
import { GatewayError } from "../../core/errors";
import { isModifiedCopy, modelGroup, originalIds, usualOffer } from "../../router/model-identity";
import { paramsFromNames } from "../../router/value/ability";
import { isSpecialPurpose, modelFacts, type ValueRouter } from "../../router/value/rank";
import type { SizeReader } from "../../adapters/ollama-size-reader";
import { buildSnapshot, type Payload } from "../build";
import type { CatalogIndex } from "../index";
import type { CatalogSnapshot, Provider } from "../schema";
import { applyUpdate, type UpdateRules } from "./compare";
import { epochModels, familyDates, indexTable, releaseDates, updateScores, type ScoreTables } from "./epoch";
import { parseOpenRouter, withOpenRouter, type OpenRouterModel } from "./openrouter";
import { SOURCES, huggingFaceUrls, parseModelsDev, type Download, type SourceId } from "./sources";
import { sizeFromFiles } from "./size";
import type { NewModel, Prediction, WatchState, WatchStore } from "./state";

const DAY = 86_400_000;
/** `…-2407` names its month. */
const monthInName = (id: string) => /-(2[3-9])(0[1-9]|1[0-2])(?=$|[-:])/.exec(id);
/** Older than this, a model that appears on a list is not new, only newly listed. */
const NEW_DAYS = 60;
/** As `modelGroup`, but the final release after a preview is news again. */
const newsGroup = (id: string) => modelGroup(id) + (/-preview(?=$|[-:])/i.test(id) ? "-preview" : "");
/** `…-latest` points at another model every few weeks. */
const isMovingName = (id: string) => /^~|-latest(?=$|[-:])/i.test(id);
const NEWS_KEPT_DAYS = 60;
const SIZES_PER_CHECK = 12;

export interface WatchPorts {
  clock: Clock;
  store: WatchStore;
  download: Download;
  /** The two score files inside Epoch's archive. */
  readEpochArchive(bytes: Uint8Array): { metadata: string; scores: string };
  readSize?: SizeReader;
  /** The model ids a provider lists for the saved key, or null when it does not say. */
  listProvider?(provider: Provider): Promise<string[] | null>;
  configured(): ReadonlySet<string>;
  hasSecret(name: string): boolean;
  /** The scores that come with this version of the app. */
  shippedScores: ScoreTables | null;
  /** The running catalog and ranking for a list, without putting them to use. */
  prepare(snapshot: CatalogSnapshot, scores: ScoreTables | null): { catalog: CatalogIndex; value: ValueRouter | null };
  /** What runs now. */
  current(): { catalog: CatalogIndex; value: ValueRouter | null } | null;
  /** Puts a list to use without a restart. */
  use(prepared: { catalog: CatalogIndex; value: ValueRouter | null }): void;
  /** The suggested models for a few usual tasks: task name to model ids. */
  suggestions(prepared: { catalog: CatalogIndex; value: ValueRouter | null }): Promise<Record<string, string[]>>;
  log(line: string): void;
}

const json = (bytes: Uint8Array): unknown => JSON.parse(new TextDecoder().decode(bytes));
const reason = (error: unknown) => (error as Error).name === "TimeoutError" ? "No answer in time." : error instanceof SyntaxError ? "The file could not be read." : error instanceof Error && error.name !== "ZodError" ? error.message : "The list has changed its form.";
/** The time of the check is part of every offer; without it, two equal lists are equal. */
const contents = (snapshot: CatalogSnapshot) => JSON.stringify([snapshot.providers, snapshot.models, snapshot.endpoints], (key, value: unknown) => key === "fetchedAt" ? undefined : value);

export class CatalogWatch {
  private line: Promise<unknown> = Promise.resolve();
  private checking = false;

  /** `shipped` is the catalog in the repository. A newer one from an update replaces what was collected here. */
  constructor(private readonly ports: WatchPorts, private readonly shipped: CatalogSnapshot) {}

  /** The list to start with. */
  async start(): Promise<{ snapshot: CatalogSnapshot; scores: ScoreTables | null }> {
    const [live, state] = await Promise.all([this.ports.store.loadCatalog("live"), this.ports.store.loadState()]);
    return live && live.generatedAt > this.shipped.generatedAt ? { snapshot: live, scores: state.scores } : { snapshot: this.shipped, scores: null };
  }

  /** True when a day has passed since the last check. */
  async due(): Promise<boolean> {
    const { auto, checkedAt } = await this.ports.store.loadState();
    return auto && (checkedAt === null || this.ports.clock.now() - checkedAt >= DAY * 0.9);
  }

  /** One change at a time. */
  private run<T>(work: () => Promise<T>): Promise<T> {
    const next = this.line.then(work, work);
    this.line = next.catch(() => undefined);
    return next;
  }

  check(): Promise<void> {
    return this.run(async () => {
      this.checking = true;
      try { await this.collect(); } finally { this.checking = false; }
    });
  }

  private async collect(): Promise<void> {
    const { ports } = this;
    const state = await ports.store.loadState();
    const now = ports.clock.now();
    const sources: WatchState["sources"] = [];
    const read = async <T>(id: SourceId, parse: (bytes: Uint8Array) => T): Promise<T | null> => {
      const { name, url, maxBytes } = SOURCES[id];
      try {
        const result = parse(await ports.download(url, maxBytes));
        sources.push({ name, ok: true, message: "" });
        return result;
      } catch (error) {
        sources.push({ name, ok: false, message: reason(error) });
        return null;
      }
    };
    const [payload, openRouter, archive] = await Promise.all([
      read("modelsDev", (bytes) => parseModelsDev(json(bytes))),
      read("openRouter", (bytes) => parseOpenRouter(json(bytes))),
      read("epoch", (bytes) => ports.readEpochArchive(bytes)),
    ]);
    if (openRouter) await ports.store.saveOpenRouter(openRouter);
    // The last good list stands in, so that a failed download does not remove models.
    const listed = openRouter ?? await ports.store.loadOpenRouter() ?? [];

    const { snapshot: live, scores: liveScores } = await this.start();
    const known = liveScores ?? ports.shippedScores;
    if (payload && archive && known) {
      try {
        const models = epochModels(archive.metadata, archive.scores, payload);
        const { tables, kept } = updateScores(known, { index: indexTable(models), families: familyDates(payload), released: releaseDates(payload) });
        state.scores = { ...tables, at: now };
        if (kept.length) ports.log(`kept the old score of ${kept.join(", ")}: the new one is too far away`);
      } catch (error) {
        const entry = sources.find(({ name }) => name === SOURCES.epoch.name);
        if (entry) Object.assign(entry, { ok: false, message: reason(error) });
      }
    }
    if (payload) {
      try {
        await ports.store.saveCatalog("fetched", await this.build(payload, listed, live, state, now));
        // A day counts from the last list that could be read; a failed check is tried again sooner.
        state.checkedAt = now;
      } catch (error) {
        Object.assign(sources.find(({ name }) => name === SOURCES.modelsDev.name)!, { ok: false, message: reason(error) });
      }
    }
    await this.readProviderLists(state, live, now);
    state.sources = sources.sort((a, b) => a.name.localeCompare(b.name));
    for (const { name, ok, message } of sources) if (!ok) ports.log(`${name}: ${message}`);
    // With nothing new to read, a list that someone went back to stays.
    if (state.auto || state.checkedAt === now) await this.settle(state); else await ports.store.saveState(state);
  }

  private async build(payload: Payload, listed: readonly OpenRouterModel[], live: CatalogSnapshot, state: WatchState, now: number): Promise<CatalogSnapshot> {
    const { snapshot } = buildSnapshot(withOpenRouter(payload, listed), new Date(now).toISOString());
    const old = new Set(live.models.map(({ id }) => id));
    const repository = new Map(listed.flatMap((model) => model.hugging_face_id ? [[model.id, model.hugging_face_id] as const] : []));
    let left = SIZES_PER_CHECK;
    for (const model of snapshot.models) {
      if (left === 0) break;
      const offer = snapshot.endpoints.find((entry) => entry.modelId === model.id && repository.has(entry.upstreamModelId));
      const repo = offer && repository.get(offer.upstreamModelId);
      if (!repo || old.has(model.id) || state.sizes[model.id] || state.sizesTried.includes(repo) || /\d+(?:\.\d+)?b\b/i.test(model.id)) continue;
      left -= 1;
      state.sizesTried.push(repo);
      const found = await this.readSize(repo);
      if (found) state.sizes[model.id] = found;
    }
    const source = { ...snapshot.source, attribution: `${snapshot.source.attribution} With additions from OpenRouter's public model list.` };
    return { ...snapshot, ...(listed.length ? { source } : {}), models: snapshot.models.map((model) => state.sizes[model.id] ? { ...model, paramsB: state.sizes[model.id]!.paramsB } : model) };
  }

  /** The count in the model's files, or the official page in its own words. */
  private async readSize(repository: string): Promise<WatchState["sizes"][string] | null> {
    const urls = huggingFaceUrls(repository);
    if (!urls) return null;
    const files = await this.ports.download(urls.data, 3_000_000).then((bytes) => sizeFromFiles(json(bytes)), () => null);
    if (files) return { paramsB: files, source: urls.data, quote: null };
    const page = await this.ports.download(urls.card, 1_000_000).then((bytes) => new TextDecoder().decode(bytes), () => null);
    const said = page ? await this.ports.readSize?.(repository.split("/")[1]!, page) : null;
    return said ? { ...said, source: urls.card } : null;
  }

  private async readProviderLists(state: WatchState, live: CatalogSnapshot, now: number): Promise<void> {
    if (!this.ports.listProvider) return;
    const configured = this.ports.configured();
    await Promise.all(live.providers.filter(({ id, kind }) => kind !== "local" && configured.has(id)).map(async (provider) => {
      const ids = await this.ports.listProvider!(provider).catch(() => null);
      if (!ids?.length) return;
      const before = state.providerLists[provider.id];
      state.providerLists[provider.id] = ids;
      const sold = new Set(live.endpoints.filter(({ providerId }) => providerId === provider.id).map(({ upstreamModelId }) => upstreamModelId));
      state.unlisted = state.unlisted.filter((entry) => entry.providerId !== provider.id || (ids.includes(entry.id) && !sold.has(entry.id)));
      // The first list only shows what the provider already had.
      if (before) state.unlisted.push(...ids.filter((id) => !before.includes(id) && !sold.has(id)).map((id) => ({ providerId: provider.id, id, seenAt: now })));
    }));
  }

  /** Puts everything that may be used to use, and keeps the list before it. */
  private async settle(state: WatchState): Promise<void> {
    const { ports } = this;
    const now = ports.clock.now();
    const { snapshot: live, scores: liveScores } = await this.start();
    const fetched = await ports.store.loadCatalog("fetched");
    if (!fetched || fetched.generatedAt <= live.generatedAt && !state.held.length) return ports.store.saveState(state);
    const rules: UpdateRules = { now, decisions: state.decisions, firstSeen: state.firstSeen, configured: ports.configured(), hasSecret: ports.hasSecret };
    const { snapshot, held, blocked } = applyUpdate(live, fetched, rules);
    state.held = held;
    state.firstSeen = Object.fromEntries(held.map(({ about }) => [about, state.firstSeen[about] ?? now]));
    if (blocked) return ports.store.saveState(state);

    const next = ports.prepare(snapshot, state.scores);
    const changed = contents(snapshot) !== contents(live);
    if (changed) {
      const before = ports.prepare(live, liveScores);
      await this.recordNews(state, live, snapshot, before, next, now);
      await ports.store.saveCatalog("previous", live);
    }
    await ports.store.saveCatalog("live", snapshot);
    await ports.store.saveState(state);
    ports.use(next);
    ports.log(`${snapshot.counts.models} models, ${snapshot.counts.endpoints} offers${changed ? "" : ", no change"}; ${held.length} change(s) held back`);
  }

  private async recordNews(state: WatchState, live: CatalogSnapshot, snapshot: CatalogSnapshot, before: ReturnType<WatchPorts["prepare"]>, next: ReturnType<WatchPorts["prepare"]>, now: number): Promise<void> {
    const seen = new Set([...state.groups, ...live.models.map(({ id }) => newsGroup(id))]);
    const fresh = new Map<string, string[]>();
    for (const { id } of snapshot.models) {
      const group = newsGroup(id);
      if (seen.has(group) || seen.has(modelGroup(id)) || isMovingName(id) || isModifiedCopy(id) || isSpecialPurpose(id)) continue;
      fresh.set(group, [...(fresh.get(group) ?? []), id]);
    }
    const [was, is] = await Promise.all([this.ports.suggestions(before), this.ports.suggestions(next)]);
    const oldest = new Date(now - NEW_DAYS * DAY).toISOString().slice(0, 10);
    const found = [...fresh].flatMap(([group, ids]): NewModel[] => {
      const modelId = originalIds(ids).sort((a, b) => a.length - b.length || a.localeCompare(b))[0]!;
      const model = next.catalog.getModel(modelId);
      const stamp = monthInName(modelId);
      const released = [model?.releaseDate, stamp ? `20${stamp[1]}-${stamp[2]}-28` : undefined].filter((date) => date !== undefined).sort()[0];
      if (!model || (released !== undefined && released < oldest) || !model.modalities.output.includes("text")) return [];
      const suggestedFor = Object.entries(is).filter(([task, picks]) => picks.some((id) => newsGroup(id) === group) && !was[task]?.some((id) => newsGroup(id) === group)).map(([task]) => task);
      return [{ modelId, name: model.name, maker: model.author, group, released: model.releaseDate ?? null, seenAt: now, suggestedFor }];
    });
    // Listed twice, as `gemini-helium` and `gemini-4-helium`: the maker's shorter name stays.
    const news = found.filter(({ group, maker, released }) => !found.some((other) => other.maker === maker && other.released === released && !/\d/.test(other.group)
      && other.group !== group && group.replace(/\d+-/g, "") === other.group));
    state.news = [...news, ...state.news].filter(({ seenAt }) => now - seenAt < NEWS_KEPT_DAYS * DAY).sort((a, b) => (b.released ?? "").localeCompare(a.released ?? ""));
    state.groups = [...new Set([...seen, ...fresh.keys()])].sort();

    // Dated before anyone knows the results, for scoring later (docs/new-models.md).
    const scoresFrom = new Date(state.scores?.at ?? live.generatedAt).toISOString().slice(0, 10);
    const row = (modelId: string, group: string): Prediction[] => {
      const ability = next.value?.profile(next.catalog, modelId)?.ability;
      const facts = modelFacts(next.catalog, modelId);
      return ability && facts ? [{
        at: new Date(now).toISOString(), modelId, group, source: ability.source, index: Number(ability.index.toFixed(2)), sd: Number(ability.sd.toFixed(2)),
        released: facts.released ?? null, reasoning: facts.reasoning, outputPerMTok: facts.outputPerMTok ?? null, paramsB: facts.paramsB ?? paramsFromNames(facts.names) ?? null, scoresFrom, catalog: snapshot.version,
      }] : [];
    };
    const rows = news.flatMap(({ modelId, group }) => row(modelId, group));
    const scored = state.estimated.flatMap((modelId) => next.catalog.getModel(modelId) ? row(modelId, newsGroup(modelId)) : []).filter(({ source }) => source === "published");
    const done = new Set(scored.map(({ modelId }) => modelId));
    state.estimated = [...state.estimated.filter((id) => !done.has(id)), ...rows.filter(({ source }) => source === "estimated").map(({ modelId }) => modelId)];
    if (rows.length || scored.length) await this.ports.store.addPredictions([...rows, ...scored]);
  }

  /** The user's answer to one held change. */
  decide(id: string, use: boolean): Promise<void> {
    return this.run(async () => {
      const state = await this.ports.store.loadState();
      if (!state.held.some((entry) => entry.id === id)) throw GatewayError.notFound("This change is no longer waiting.");
      state.decisions[id] = use;
      await this.settle(state);
    });
  }

  /** Swaps the last two lists, so doing it twice changes nothing. The daily check stops, or it would undo this. */
  back(): Promise<void> {
    return this.run(async () => {
      const { store } = this.ports;
      const previous = await store.loadCatalog("previous");
      if (!previous) throw GatewayError.badRequest("There is no earlier list to go back to.");
      const { snapshot: live } = await this.start();
      const state = await store.loadState();
      // Marked as newer than the shipped list, or the next start would skip it.
      const restored = { ...previous, generatedAt: Math.max(previous.generatedAt, this.shipped.generatedAt + 1) };
      await store.saveCatalog("previous", live);
      await store.saveCatalog("live", restored);
      await store.saveState({ ...state, auto: false, held: [] });
      this.ports.use(this.ports.prepare(restored, state.scores));
    });
  }

  setAuto(auto: boolean): Promise<void> {
    return this.run(async () => { await this.ports.store.saveState({ ...await this.ports.store.loadState(), auto }); });
  }

  async status(): Promise<CatalogWatchStatus> {
    const [state, canGoBack] = await Promise.all([this.ports.store.loadState(), this.ports.store.hasCatalog("previous")]);
    const running = this.ports.current();
    return {
      available: true, auto: state.auto, checking: this.checking, checkedAt: state.checkedAt, canGoBack,
      sources: state.sources, held: state.held.map(({ about: _about, ...change }) => { void _about; return change; }), unlisted: state.unlisted,
      news: !running ? [] : state.news.filter(({ modelId }) => running.catalog.getModel(modelId)).map(({ group: _group, ...model }) => {
        void _group;
        const offers = running.catalog.getEndpoints(model.modelId).map((endpoint) => ({ modelId: model.modelId, endpoint }));
        const { pricing } = usualOffer(offers).endpoint;
        return {
          ...model, evidence: running.value?.profile(running.catalog, model.modelId)?.ability.source ?? null,
          pricePerMTok: pricing.promptPico || pricing.completionPico ? { input: pricing.promptPico / 1e6, output: pricing.completionPico / 1e6 } : null,
        };
      }),
    };
  }
}

