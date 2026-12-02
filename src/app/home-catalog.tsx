"use client";

import { useRef, useEffect, useMemo, useState } from "react";

type FilterMode = "all" | "capability" | "context" | "price";

interface SampleRow {
  id: string;
  name: string;
  provider: string;
  caps: string[];
  context: string;
  price: string;
  color: string;
}

const SAMPLE_ROWS: SampleRow[] = [
  { id: "s1", name: "ChatGPT Astra", provider: "OpenAI", caps: ["chat", "tools", "json", "reasoning"], context: "1M", price: "$1.10 / $4.40", color: "var(--energy-0)" },
  { id: "s2", name: "ChatGPT Sol", provider: "OpenAI", caps: ["chat", "tools", "json"], context: "400K", price: "$0.45 / $1.80", color: "var(--energy-2)" },
  { id: "s3", name: "Claude Opus", provider: "Anthropic", caps: ["chat", "tools", "json", "reasoning"], context: "500K", price: "$1.50 / $7.50", color: "var(--energy-1)" },
  { id: "s4", name: "Claude Sonnet", provider: "Anthropic", caps: ["chat", "tools", "json"], context: "500K", price: "$0.60 / $3.00", color: "var(--energy-1)" },
  { id: "s5", name: "Claude Haiku", provider: "Anthropic", caps: ["chat", "tools"], context: "200K", price: "$0.10 / $0.50", color: "var(--energy-4)" },
  { id: "s6", name: "Gemini 4 Argon", provider: "Google", caps: ["chat", "images", "tools", "json", "reasoning"], context: "2M", price: "$0.35 / $1.40", color: "var(--energy-3)" },
  { id: "s7", name: "DeepSeek V4.1", provider: "DeepSeek", caps: ["chat", "tools", "json", "reasoning"], context: "256K", price: "$0.14 / $0.56", color: "var(--energy-0)" },
];

const CAPABILITY_FILTERS = ["all", "chat", "tools", "json", "reasoning"];

export function HomeCatalogScene() {
  const seq = useRef<number | null>(null);
  const raf = useRef<number | null>(null);
  const reduced = useRef(false);
  const [filter, setFilter] = useState<FilterMode>("all");
  const [search, setSearch] = useState("");

  const filtered = useMemo(() => {
    return SAMPLE_ROWS.filter((r) => {
      if (filter === "all") return true;
      return r.caps.includes(filter);
    });
  }, [filter]);

  const searched = useMemo(() => {
    if (!search.trim()) return filtered;
    const q = search.trim().toLowerCase();
    return filtered.filter(
      (r) => r.name.toLowerCase().includes(q) || r.provider.toLowerCase().includes(q),
    );
  }, [filtered, search]);

  useEffect(() => {
    reduced.current = window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches ?? false;
  }, []);

  useEffect(() => {
    if (reduced.current) return;
    seq.current = 0;
    function step() {
      seq.current = (seq.current ?? 0) + 1;
      if (seq.current !== null) {
        const t = (seq.current % 160) / 160;
        document.querySelectorAll<HTMLElement>("[data-catalog-shimmer]").forEach((el, i) => {
          el.style.backgroundPosition = `-${200 * (((seq.current ?? 0) * 0.002 + i * 0.3) % 1)}% 0`;
        });
      }
      raf.current = requestAnimationFrame(step);
    }
    raf.current = requestAnimationFrame(step);
    return () => {
      if (raf.current !== null) cancelAnimationFrame(raf.current);
    };
  }, []);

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
          ChatGPT, Claude, Gemini and DeepSeek flagships are pulled from upstream
          providers and normalized into one catalog. Filter by capability, context
          window, or price per token.
        </p>

        <div className="catalog-scene__controls">
          <div className="catalog-filters" role="group" aria-label="Filter by capability">
            {CAPABILITY_FILTERS.map((f) => (
              <button
                key={f}
                type="button"
                className={`catalog-filter ${filter === f ? "catalog-filter--active" : ""}`}
                onClick={() => setFilter(f as FilterMode)}
                aria-pressed={filter === f}
              >
                {f === "all" ? "All" : f.charAt(0).toUpperCase() + f.slice(1)}
              </button>
            ))}
          </div>
          <div className="catalog-search">
            <span className="catalog-search__icon" aria-hidden="true">⌕</span>
            <input
              type="search"
              className="catalog-search__input"
              placeholder="Filter by model or provider"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              aria-label="Filter models"
            />
          </div>
        </div>

        <div className="catalog-scene__grid" role="list" aria-label="Sample models">
          {searched.map((row, idx) => (
            <div
              key={row.id}
              role="listitem"
              className={`catalog-row ${idx < 3 ? "catalog-row--entered" : ""}`}
              style={{ transitionDelay: `${idx * 0.08}s` }}
            >
              <div className="catalog-row__dot" style={{ background: row.color }} data-catalog-shimmer />
              <div className="catalog-row__info">
                <div className="catalog-row__top">
                  <span className="catalog-row__name">{row.name}</span>
                  <span className="catalog-row__provider">{row.provider}</span>
                </div>
                <div className="catalog-row__caps">
                  {row.caps.map((c) => (
                    <span key={c} className="catalog-row__cap" data-catalog-shimmer>{c}</span>
                  ))}
                </div>
                <div className="catalog-row__meta">
                  <span className="catalog-row__context">Context · {row.context}</span>
                  <span className="catalog-row__price" data-catalog-shimmer>{row.price}</span>
                </div>
              </div>
            </div>
          ))}
        </div>

        <div className="catalog-scene__note">
          <span className="badge">Sample data</span>
          <p className="catalog-scene__note-text">
            The rows above are illustrative examples of flagship entries. Real catalog
            entries are synchronized from upstream providers.
          </p>
        </div>
      </div>
    </section>
  );
}
