import type {
  CatalogEndpoint,
  CatalogModel,
  CatalogSnapshot,
  CatalogWorkflow,
  Provider,
  SizeClass,
} from "./schema";

/**
 * Read-only catalog index. Built once at startup from a validated snapshot, so
 * routing never re-parses or re-validates JSON per request.
 */
export class CatalogIndex {
  private readonly models = new Map<string, CatalogModel>();
  private readonly endpoints = new Map<string, CatalogEndpoint>();
  private readonly endpointsByModel = new Map<string, CatalogEndpoint[]>();
  private readonly providers = new Map<string, Provider>();
  private readonly aliases = new Map<string, string>();
  readonly counts: CatalogSnapshot["counts"];
  readonly version: string;
  readonly generatedAt: number;
  readonly source: CatalogSnapshot["source"];
  readonly aliasConflicts: number;
  readonly workflows: readonly CatalogWorkflow[];

  private constructor(snapshot: CatalogSnapshot) {
    this.version = snapshot.version;
    this.generatedAt = snapshot.generatedAt;
    this.source = snapshot.source;
    this.counts = snapshot.counts;
    this.workflows = snapshot.workflows ?? [];

    for (const provider of snapshot.providers) this.providers.set(provider.id, provider);
    for (const model of snapshot.models) {
      this.models.set(model.id, model);
      this.aliases.set(model.id, model.id);
    }

    let conflicts = 0;
    for (const model of snapshot.models) {
      for (const alias of model.aliases) {
        const existing = this.aliases.get(alias);
        if (existing && existing !== model.id) {
          conflicts++;
          continue;
        }
        this.aliases.set(alias, model.id);
      }
    }
    this.aliasConflicts = conflicts;

    for (const endpoint of snapshot.endpoints) {
      this.endpoints.set(endpoint.id, endpoint);
      const bucket = this.endpointsByModel.get(endpoint.modelId) ?? [];
      bucket.push(endpoint);
      this.endpointsByModel.set(endpoint.modelId, bucket);
    }
  }

  static fromSnapshot(snapshot: CatalogSnapshot): CatalogIndex {
    return new CatalogIndex(snapshot);
  }

  getModel(id: string): CatalogModel | null {
    const canonical = this.resolveId(id);
    return canonical ? (this.models.get(canonical) ?? null) : null;
  }

  /** Canonical id for a model id or a provider alias. */
  resolveId(id: string): string | null {
    return this.aliases.get(id) ?? this.aliases.get(id.toLowerCase()) ?? null;
  }

  getEndpoints(modelId: string): readonly CatalogEndpoint[] {
    const canonical = this.resolveId(modelId);
    return canonical ? (this.endpointsByModel.get(canonical) ?? []) : [];
  }

  getEndpoint(id: string): CatalogEndpoint | null {
    return this.endpoints.get(id) ?? null;
  }

  getProvider(id: string): Provider | null {
    return this.providers.get(id) ?? null;
  }

  listModels(): CatalogModel[] {
    return [...this.models.values()];
  }

  listProviders(): Provider[] {
    return [...this.providers.values()];
  }

  /** Cheapest active endpoint for a model, used for catalog listings. */
  cheapestEndpoint(modelId: string): CatalogEndpoint | null {
    const endpoints = this.getEndpoints(modelId).filter((endpoint) => endpoint.status === "active");
    if (endpoints.length === 0) return null;
    return endpoints.reduce((best, endpoint) =>
      blendedPico(endpoint) < blendedPico(best) ? endpoint : best,
    );
  }

  bySizeClass(classes: readonly SizeClass[]): CatalogModel[] {
    const wanted = new Set(classes);
    return this.listModels().filter((model) => model.sizeClass && wanted.has(model.sizeClass));
  }

  /** Candidate models matching a selector, cheapest first for stable routing. */
  selectModels(input: {
    sizeClass?: readonly SizeClass[];
    minContext?: number;
    requires?: readonly string[];
  }): CatalogModel[] {
    const wanted = input.sizeClass ? new Set(input.sizeClass) : null;
    return this.listModels()
      .filter((model) => (wanted ? Boolean(model.sizeClass && wanted.has(model.sizeClass)) : true))
      .filter((model) => (input.minContext ? model.contextLength >= input.minContext : true))
      .filter((model) => {
        if (!input.requires?.length) return true;
        return this.getEndpoints(model.id).some((endpoint) =>
          input.requires!.every((parameter) => endpoint.supportedParameters.includes(parameter)),
        );
      })
      .sort((a, b) => blendedCheapest(this, a.id) - blendedCheapest(this, b.id) || a.id.localeCompare(b.id));
  }
}

/** Sorting key for "price": prompt + completion pico per token. */
export function blendedPico(endpoint: CatalogEndpoint): number {
  return endpoint.pricing.promptPico + endpoint.pricing.completionPico;
}

function blendedCheapest(catalog: CatalogIndex, modelId: string): number {
  const cheapest = catalog.getEndpoints(modelId)
    .filter((endpoint) => endpoint.status === "active")
    .reduce((best, endpoint) => Math.min(best, blendedPico(endpoint)), Number.POSITIVE_INFINITY);
  return Number.isFinite(cheapest) ? cheapest : Number.MAX_SAFE_INTEGER;
}
