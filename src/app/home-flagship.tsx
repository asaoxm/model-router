"use client";

import { useEffect, useRef, useState, type CSSProperties } from "react";
import { Icon } from "@/components/ui/icon";

interface RoutingSample {
  task: string;
  decision: string;
  fit: number;
  cost: number;
  latency: number;
  model: string;
  served: string;
  elapsed: string;
}

interface FlagshipModel {
  name: string;
  family: string;
  monogram: string;
  blurb: string;
  bestFor: string;
  context: string;
  accent: string;
  routing: RoutingSample;
}

export const FLAGSHIP_MODELS: FlagshipModel[] = [
  {
    name: "ChatGPT Astra",
    family: "OpenAI",
    monogram: "As",
    blurb:
      "Long-horizon reasoning with a million-token working memory. The model you hand the whole repository to.",
    bestFor: "Deep reasoning",
    context: "1M tokens",
    accent: "var(--energy-0)",
    routing: {
      task: "Refactor the billing webhook and explain the race condition.",
      decision:
        "Score for multi-step code reasoning was the highest in the catalog, and the repository fit in one context.",
      fit: 96,
      cost: 54,
      latency: 61,
      model: "openai/chatgpt-astra",
      served: "OpenAI",
      elapsed: "2.4s",
    },
  },
  {
    name: "ChatGPT Sol",
    family: "OpenAI",
    monogram: "So",
    blurb:
      "The fast frontier tier: Astra-level judgement at chat latency, built for high-volume product traffic.",
    bestFor: "Product chat",
    context: "400K tokens",
    accent: "var(--energy-2)",
    routing: {
      task: "Summarise 400 support threads into 12 product themes.",
      decision:
        "Frontier judgement at chat latency, so the batch finishes inside the 30-second budget.",
      fit: 91,
      cost: 70,
      latency: 88,
      model: "openai/chatgpt-sol",
      served: "OpenAI",
      elapsed: "0.9s",
    },
  },
  {
    name: "OpenAI o3-pro",
    family: "OpenAI",
    monogram: "o3",
    blurb:
      "Deep deliberate reasoning for hard mathematics, architecture reviews, and formal verification.",
    bestFor: "Deep verification",
    context: "200K tokens",
    accent: "color-mix(in srgb, var(--energy-0) 62%, var(--energy-2))",
    routing: {
      task: "Verify invariants across the distributed lock state machine.",
      decision:
        "Ranked first across empirical reasoning and code benchmarks; highest deliberation accuracy.",
      fit: 98,
      cost: 46,
      latency: 55,
      model: "openai/o3-pro",
      served: "OpenAI",
      elapsed: "3.4s",
    },
  },
  {
    name: "Claude Opus",
    family: "Anthropic",
    monogram: "Op",
    blurb:
      "Careful multi-step analysis and some of the steadiest code generation in the catalog.",
    bestFor: "Analysis & code",
    context: "500K tokens",
    accent: "var(--energy-1)",
    routing: {
      task: "Add an idempotency key and a regression test to the payments API.",
      decision:
        "Steadiest code generation in the catalog; the composite beat cheaper models on this diff.",
      fit: 95,
      cost: 51,
      latency: 64,
      model: "anthropic/claude-opus-4.6",
      served: "Anthropic",
      elapsed: "1.9s",
    },
  },
  {
    name: "Claude Sonnet 5.5",
    family: "Anthropic",
    monogram: "S5",
    blurb:
      "Newest Sonnet generation: flagship agentic coding precision paired with rapid multi-turn speed.",
    bestFor: "Coding workflows",
    context: "1M tokens",
    accent: "color-mix(in srgb, var(--energy-1) 68%, var(--energy-3))",
    routing: {
      task: "Migrate 24 REST handlers onto typed schemas with unit tests.",
      decision:
        "Outperforms prior Opus tiers on multi-file refactors while cutting turn latency in half.",
      fit: 94,
      cost: 68,
      latency: 84,
      model: "anthropic/claude-sonnet-5-5",
      served: "Anthropic",
      elapsed: "1.3s",
    },
  },
  {
    name: "Claude Sonnet",
    family: "Anthropic",
    monogram: "Sn",
    blurb:
      "The everyday frontier: close to Opus on most tasks, quick enough for agent loops.",
    bestFor: "Agents",
    context: "500K tokens",
    accent: "color-mix(in srgb, var(--energy-1) 58%, var(--energy-0))",
    routing: {
      task: "Drive the agent loop that triages 2,000 tickets an hour.",
      decision:
        "Within two points of Opus on agent tasks and fast enough to stay inside the loop budget.",
      fit: 90,
      cost: 74,
      latency: 86,
      model: "anthropic/claude-sonnet-4.6",
      served: "Anthropic",
      elapsed: "1.1s",
    },
  },
  {
    name: "Claude Haiku",
    family: "Anthropic",
    monogram: "Ha",
    blurb:
      "The small, cheap Claude tier. Classification, extraction, and routing decisions at scale.",
    bestFor: "High volume",
    context: "200K tokens",
    accent: "var(--energy-4)",
    routing: {
      task: "Classify 10M log lines into severity buckets.",
      decision:
        "Cheapest model that clears the accuracy floor for classification, so the cap goes furthest.",
      fit: 82,
      cost: 95,
      latency: 93,
      model: "anthropic/claude-haiku-4.5",
      served: "Anthropic",
      elapsed: "0.4s",
    },
  },
  {
    name: "Gemini 4 Argon",
    family: "Google",
    monogram: "Ar",
    blurb:
      "Multimodal reasoning across text, image, audio, and video with a very wide context window.",
    bestFor: "Multimodal",
    context: "2M tokens",
    accent: "var(--energy-3)",
    routing: {
      task: "Read a 90-minute incident recording and extract the timeline.",
      decision:
        "Only option that can read audio and video in the same call without chunking the recording.",
      fit: 93,
      cost: 63,
      latency: 70,
      model: "google/gemini-4-argon",
      served: "Google",
      elapsed: "3.2s",
    },
  },
  {
    name: "Gemini 3.6 Flash",
    family: "Google",
    monogram: "Gf",
    blurb:
      "Million-token multimodal speedster for structured extraction, search grounding, and live UI.",
    bestFor: "Fast multimodal",
    context: "1M tokens",
    accent: "color-mix(in srgb, var(--energy-4) 55%, var(--energy-2))",
    routing: {
      task: "Extract typed line items from 500 scanned PDF receipts.",
      decision:
        "Native PDF and vision support with sub-second time to first token and minimal per-call cost.",
      fit: 89,
      cost: 91,
      latency: 95,
      model: "google/gemini-3.6-flash",
      served: "Google",
      elapsed: "0.6s",
    },
  },
  {
    name: "DeepSeek V4.1",
    family: "DeepSeek",
    monogram: "V4",
    blurb:
      "Open-weight reasoning at a fraction of the frontier price. Strong maths, honest traces.",
    bestFor: "Cost-efficient reasoning",
    context: "256K tokens",
    accent: "color-mix(in srgb, var(--energy-2) 55%, var(--energy-3))",
    routing: {
      task: "Prove the scheduling lemma and write the proof to LaTeX.",
      decision:
        "Reasoning quality near the frontier at roughly a tenth of the price per million tokens.",
      fit: 88,
      cost: 92,
      latency: 72,
      model: "deepseek/deepseek-v4.1",
      served: "DeepSeek",
      elapsed: "2.1s",
    },
  },
];

export const FLAGSHIP_NAMES = FLAGSHIP_MODELS.map((model) => model.name);

/**
 * Stripe-style pinned runway: the section is tall, the stage is sticky, and
 * scroll progress slides the model cards sideways instead of scrolling the
 * page. Reduced-motion and small screens fall back to a plain grid in CSS.
 *
 * Every card opens a native <dialog>, which gives us the focus trap, Escape
 * handling, inert background, and focus restore without extra JavaScript.
 */
export function HomeFlagshipScene() {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [active, setActive] = useState<FlagshipModel | null>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (active && !dialog.open) dialog.showModal();
    if (!active && dialog.open) dialog.close();
  }, [active]);

  return (
    <section
      className="flagship"
      id="flagship"
      aria-labelledby="flagship-title"
      data-scroll-scene
      data-pin-scene
    >
      <div className="flagship__sticky">
        <div className="flagship__aura" aria-hidden="true" data-parallax="0.2" />

        <div className="flagship__head">
          <div className="scene__eyebrow">Flagship models, routed</div>
          <h2 id="flagship-title" className="flagship__title">
            <span>ChatGPT Astra. Claude Opus.</span>
            <em>Gemini 4 Argon. One route.</em>
          </h2>
          <p className="flagship__sub">
            Sol, Sonnet, Haiku and DeepSeek V4.1 sit in the same catalog. Every
            request is scored against the frontier, then served by whichever
            model fits the task, the budget, and the latency target.
          </p>
        </div>

        <div className="flagship__runway" data-hscroll-view>
          <div className="flagship__track" data-hscroll>
            {FLAGSHIP_MODELS.map((model, index) => (
              <article
                key={model.name}
                className="model-card"
                style={
                  {
                    "--accent": model.accent,
                    "--i": index,
                  } as CSSProperties
                }
                onPointerMove={(event) => {
                  const rect = event.currentTarget.getBoundingClientRect();
                  event.currentTarget.style.setProperty("--mx", `${(event.clientX - rect.left).toFixed(0)}px`);
                  event.currentTarget.style.setProperty("--my", `${(event.clientY - rect.top).toFixed(0)}px`);
                }}
              >
                <div className="model-card__head">
                  <span className="model-card__monogram" aria-hidden="true">
                    {model.monogram}
                  </span>
                  <div className="model-card__id">
                    <p className="model-card__family">{model.family}</p>
                    <h3 className="model-card__name">{model.name}</h3>
                  </div>
                  <span className="model-card__index" aria-hidden="true">
                    {String(index + 1).padStart(2, "0")}
                  </span>
                </div>

                <p className="model-card__blurb">{model.blurb}</p>

                <dl className="model-card__specs">
                  <div>
                    <dt>Best for</dt>
                    <dd>{model.bestFor}</dd>
                  </div>
                  <div>
                    <dt>Window</dt>
                    <dd>{model.context}</dd>
                  </div>
                </dl>

                <div className="model-card__foot" aria-hidden="true">
                  <span>Routing sample</span>
                  <Icon name="arrow_outward" size={14} />
                </div>

                <div className="model-card__rail" aria-hidden="true">
                  <span />
                </div>

                <button
                  type="button"
                  className="model-card__open"
                  aria-label={`Open ${model.name} routing sample`}
                  aria-haspopup="dialog"
                  onClick={() => setActive(model)}
                />
              </article>
            ))}
          </div>
        </div>

        <div className="flagship__foot">
          <div className="flagship__progress" aria-hidden="true">
            <span />
          </div>
        </div>
      </div>

      <dialog
        ref={dialogRef}
        className="flagship-dialog"
        aria-labelledby="flagship-dialog-title"
        onClose={() => setActive(null)}
        onClick={(event) => {
          if (event.target === dialogRef.current) setActive(null);
        }}
      >
        {active ? (
          <div
            className="flagship-dialog__panel"
            style={{ "--accent": active.accent } as CSSProperties}
          >
            <header className="flagship-dialog__head">
              <span className="model-card__monogram" aria-hidden="true">
                {active.monogram}
              </span>
              <div className="model-card__id">
                <p className="model-card__family">{active.family}</p>
                <h3 id="flagship-dialog-title" className="flagship-dialog__title">
                  {active.name}
                </h3>
              </div>
              <button
                type="button"
                className="flagship-dialog__close"
                aria-label="Close routing sample"
                onClick={() => setActive(null)}
              >
                <Icon name="close" size={20} />
              </button>
            </header>

            <p className="flagship-dialog__blurb">{active.blurb}</p>

            <dl className="model-card__specs flagship-dialog__specs">
              <div>
                <dt>Best for</dt>
                <dd>{active.bestFor}</dd>
              </div>
              <div>
                <dt>Window</dt>
                <dd>{active.context}</dd>
              </div>
            </dl>

            <div className="flagship-dialog__sample">
              <p className="flagship-dialog__label">Routing sample</p>
              <p className="flagship-dialog__task">
                &ldquo;{active.routing.task}&rdquo;
              </p>
              <p className="flagship-dialog__decision">
                {active.routing.decision}
              </p>

              <ul className="flagship-dialog__scores">
                {[
                  { label: "Fit", value: active.routing.fit },
                  { label: "Cost", value: active.routing.cost },
                  { label: "Latency", value: active.routing.latency },
                ].map((score) => (
                  <li key={score.label} className="flagship-dialog__score">
                    <span className="flagship-dialog__score-name">
                      {score.label}
                    </span>
                    <span
                      className="flagship-dialog__score-bar"
                      aria-hidden="true"
                    >
                      <span style={{ "--v": `${score.value}%` } as CSSProperties} />
                    </span>
                    <span className="flagship-dialog__score-val">
                      {score.value}
                    </span>
                  </li>
                ))}
              </ul>

              <pre className="flagship-dialog__code">
                <code>{`POST /v1/chat/completions
{
  "model": "${active.routing.model}",
  "stream": true
}`}</code>
              </pre>
              <p className="flagship-dialog__meta">
                Served by {active.routing.served} in {active.routing.elapsed}
              </p>
            </div>

            <p className="flagship-dialog__note">
              Illustrative decision from the static router. Real scores depend
              on your catalog, policy, and budget.
            </p>
          </div>
        ) : null}
      </dialog>
    </section>
  );
}
