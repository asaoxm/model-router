"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

type CapabilityFilter = "all" | "tools" | "json" | "reasoning" | "vision";

interface ApiModelItem {
  id: string;
  name: string;
  context_length: number;
  architecture?: {
    input_modalities?: string[];
    output_modalities?: string[];
  };
  pricing?: {
    prompt?: string | null;
    completion?: string | null;
  };
  supported_parameters?: string[];
}

interface ApiModelsResponse {
  data: ApiModelItem[];
  total_count?: number;
  total?: number;
  links?: { next: string | null };
}

const PAGE_SIZE = 6;
const CAPABILITY_FILTERS: ReadonlyArray<{ id: CapabilityFilter; label: string }> = [
  { id: "all", label: "All" },
  { id: "tools", label: "Tools" },
  { id: "json", label: "JSON" },
  { id: "reasoning", label: "Reasoning" },
  { id: "vision", label: "Vision" },
];

const PROVIDER_LABELS: Record<string, string> = {
  openai: "OpenAI",
  anthropic: "Anthropic",
  google: "Google",
  deepseek: "DeepSeek",
  xai: "xAI",
  "x-ai": "xAI",
  "meta-llama": "Meta",
  mistralai: "Mistral",
  qwen: "Qwen",
  alibaba: "Alibaba",
  moonshotai: "Moonshot",
  kimi: "Kimi",
  zhipuai: "Zhipu",
  minimax: "MiniMax",
  ollama: "Ollama",
};

const PROVIDER_ACCENTS: Record<string, string> = {
  openai: "var(--energy-0)",
  anthropic: "var(--energy-1)",
  google: "var(--energy-3)",
  deepseek: "var(--energy-2)",
  xai: "var(--energy-4)",
  "x-ai": "var(--energy-4)",
};

function providerSlug(id: string): string {
  const slash = id.indexOf("/");
  return slash > 0 ? id.slice(0, slash).toLowerCase() : "catalog";
}

function providerLabel(id: string): string {
  const slug = providerSlug(id);
  if (PROVIDER_LABELS[slug]) return PROVIDER_LABELS[slug];
  return slug.charAt(0).toUpperCase() + slug.slice(1);
}

function providerColor(id: string): string {
  return PROVIDER_ACCENTS[providerSlug(id)] ?? "var(--energy-0)";
}

function formatContext(tokens: number): string {
  if (!tokens || tokens <= 0) return "—";
  if (tokens >= 1_000_000) {
    const millions = tokens / 1_000_000;
    return `${Number.isInteger(millions) ? millions : millions.toFixed(1)}M`;
  }
  if (tokens >= 1_000) {
    return `${Math.round(tokens / 1_000)}K`;
  }
  return String(tokens);
}

function formatUsdPerMillion(perToken: number): string {
  const perMillion = perToken * 1_000_000;
  if (perMillion === 0) return "$0";
  if (perMillion < 0.01) return `$${perMillion.toFixed(3)}`;
  return `$${perMillion.toFixed(2)}`;
}

function formatPricePair(pricing?: ApiModelItem["pricing"]): string {
  if (!pricing || pricing.prompt == null || pricing.completion == null) return "—";
  const prompt = Number(pricing.prompt);
  const completion = Number(pricing.completion);
  if (!Number.isFinite(prompt) || !Number.isFinite(completion)) return "—";
  if (prompt === 0 && completion === 0) return "Free / local";
  return `${formatUsdPerMillion(prompt)} / ${formatUsdPerMillion(completion)}`;
}

function extractCapabilities(model: ApiModelItem): string[] {
  const caps = ["text"];
  const inputs = model.architecture?.input_modalities ?? [];
  const params = new Set(model.supported_parameters ?? []);
  if (inputs.includes("image")) caps.push("vision");
  if (params.has("tools")) caps.push("tools");
  if (params.has("response_format")) caps.push("json");
  if (params.has("reasoning")) caps.push("reasoning");
  return caps;
}

interface CatalogFetchState {
  key: string;
  items: ApiModelItem[];
  total: number;
  hasNext: boolean;
  error: string | null;
}

export function HomeCatalogScene() {
  const [filter, setFilter] = useState<CapabilityFilter>("all");
  const [searchInput, setSearchInput] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [page, setPage] = useState(0);
  const [retryTick, setRetryTick] = useState(0);
  const [state, setState] = useState<CatalogFetchState | null>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedQuery(searchInput.trim());
    }, 220);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  const queryParams = new URLSearchParams({
    limit: String(PAGE_SIZE),
    offset: String(page * PAGE_SIZE),
  });
  if (filter !== "all") queryParams.set("capability", filter);
  if (debouncedQuery) queryParams.set("q", debouncedQuery);
  const queryString = queryParams.toString();
  const requestKey = `${queryString}#${retryTick}`;

  useEffect(() => {
    const controller = new AbortController();

    fetch(`/api/v1/models?${queryString}`, { signal: controller.signal })
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return (await res.json()) as ApiModelsResponse;
      })
      .then((payload) => {
        const rows = Array.isArray(payload.data) ? payload.data : [];
        const totalCount = payload.total_count ?? payload.total ?? rows.length;
        setState({
          key: requestKey,
          items: rows,
          total: totalCount,
          hasNext: Boolean(payload.links?.next),
          error: null,
        });
      })
      .catch((err: unknown) => {
        if ((err as { name?: string })?.name === "AbortError") return;
        setState((prev) => ({
          key: requestKey,
          items: prev?.items ?? [],
          total: prev?.total ?? 0,
          hasNext: false,
          error: "Could not reach the live catalog endpoint.",
        }));
      });

    return () => controller.abort();
  }, [queryString, requestKey]);

  const loading = state?.key !== requestKey;
  const items = state?.items ?? [];
  const total = state?.total ?? 0;
  const hasNext = state?.hasNext ?? false;
  const error = state?.error ?? null;

  const showPagination = filter === "all";
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const rangeStart = total === 0 ? 0 : page * PAGE_SIZE + 1;
  const rangeEnd = page * PAGE_SIZE + items.length;
  const activeFilterLabel = CAPABILITY_FILTERS.find((entry) => entry.id === filter)?.label ?? "All";

  const handleFilterChange = (nextFilter: CapabilityFilter) => {
    setFilter(nextFilter);
    setPage(0);
  };

  const handleSearchChange = (nextValue: string) => {
    setSearchInput(nextValue);
    setPage(0);
  };

  return (
    <section className="scene scene--catalog" aria-labelledby="catalog-title">
      <div className="scene__rail" data-catalog-rail>
        <span className="scene__rail-tag">Scene 06</span>
        <span className="scene__rail-line" data-catalog-rail-line />
      </div>

      <div className="catalog-scene">
        <div className="scene__eyebrow">Model catalog</div>
        <h2 id="catalog-title" className="catalog-scene__title">
          One catalog. Every flagship.
        </h2>
        <p className="catalog-scene__sub">
          OpenAI, Anthropic, Google, DeepSeek, and open-weight models are normalized
          into one gateway catalog ranked by benchmark strength. Filter by capability
          or inspect per-token pricing.
        </p>

        <div className="catalog-scene__controls">
          <div className="catalog-filters" role="group" aria-label="Filter by capability">
            {CAPABILITY_FILTERS.map((entry) => (
              <button
                key={entry.id}
                type="button"
                className={`catalog-filter ${filter === entry.id ? "catalog-filter--active" : ""}`}
                onClick={() => handleFilterChange(entry.id)}
                aria-pressed={filter === entry.id}
              >
                {entry.label}
              </button>
            ))}
          </div>
          <div className="catalog-search">
            <span className="catalog-search__icon" aria-hidden="true">⌕</span>
            <input
              type="search"
              className="catalog-search__input"
              placeholder="Search model or provider"
              value={searchInput}
              onChange={(e) => handleSearchChange(e.target.value)}
              aria-label="Search models"
            />
          </div>
        </div>

        <div className="catalog-scene__grid" role="list" aria-label="Catalog models" aria-busy={loading}>
          {loading && items.length === 0 ? (
            Array.from({ length: PAGE_SIZE }).map((_, idx) => (
              <div
                key={`skeleton-${idx}`}
                role="listitem"
                className="catalog-row catalog-row--skeleton"
                aria-hidden="true"
              >
                <div className="catalog-row__dot" style={{ background: "var(--home-line)" }} />
                <div className="catalog-row__info">
                  <span className="catalog-skeleton-bar" style={{ width: "44%" }} />
                  <span className="catalog-skeleton-bar" style={{ width: "68%" }} />
                </div>
              </div>
            ))
          ) : error ? (
            <div className="catalog-row" role="status">
              <div className="catalog-row__dot" style={{ background: "var(--energy-4)" }} />
              <div className="catalog-row__meta" style={{ width: "100%" }}>
                <span className="catalog-row__context">{error}</span>
                <button
                  type="button"
                  className="catalog-pagination__btn"
                  onClick={() => setRetryTick((tick) => tick + 1)}
                >
                  Retry
                </button>
              </div>
            </div>
          ) : items.length === 0 ? (
            <div className="catalog-row" role="status">
              <div className="catalog-row__dot" style={{ background: "var(--home-muted)" }} />
              <div className="catalog-row__meta" style={{ width: "100%" }}>
                <span className="catalog-row__context">No models match the active filter.</span>
                <button
                  type="button"
                  className="catalog-pagination__btn"
                  onClick={() => {
                    setFilter("all");
                    setSearchInput("");
                    setPage(0);
                  }}
                >
                  Reset filters
                </button>
              </div>
            </div>
          ) : (
            items.map((model, idx) => {
              const caps = extractCapabilities(model);
              return (
                <Link
                  key={model.id}
                  href={`/dashboard/models?model=${encodeURIComponent(model.id)}`}
                  role="listitem"
                  className="catalog-row catalog-row--link catalog-row--entered"
                  style={{ transitionDelay: `${idx * 0.04}s` }}
                >
                  <div className="catalog-row__dot" style={{ background: providerColor(model.id) }} />
                  <div className="catalog-row__info">
                    <div className="catalog-row__top">
                      <div className="catalog-row__titles">
                        <span className="catalog-row__name">{model.name}</span>
                        <span className="catalog-row__id">{model.id}</span>
                      </div>
                      <span className="catalog-row__provider">{providerLabel(model.id)}</span>
                    </div>
                    <div className="catalog-row__caps">
                      {caps.map((cap) => (
                        <span key={cap} className="catalog-row__cap">{cap}</span>
                      ))}
                    </div>
                    <div className="catalog-row__meta">
                      <span className="catalog-row__context">
                        Context · {formatContext(model.context_length)}
                      </span>
                      <span className="catalog-row__price">{formatPricePair(model.pricing)}</span>
                    </div>
                  </div>
                </Link>
              );
            })
          )}
        </div>

        <div className="catalog-pagination">
          {showPagination ? (
            <div className="catalog-pagination__controls">
              <button
                type="button"
                className="catalog-pagination__btn"
                onClick={() => setPage((p) => Math.max(0, p - 1))}
                disabled={page === 0 || loading}
              >
                Previous
              </button>
              <button
                type="button"
                className="catalog-pagination__btn"
                onClick={() => setPage((p) => p + 1)}
                disabled={!hasNext || loading}
              >
                Next
              </button>
            </div>
          ) : null}
          <span className="catalog-pagination__meta">
            {total > 0
              ? showPagination
                ? `Page ${page + 1} of ${totalPages} · ${rangeStart}–${rangeEnd} of ${total.toLocaleString()}`
                : `Top ${items.length} for ${activeFilterLabel} · ${total.toLocaleString()} models`
              : "0 models"}
          </span>
          <Link href="/dashboard/models" className="catalog-pagination__all">
            Open full catalog →
          </Link>
        </div>
      </div>
    </section>
  );
}
