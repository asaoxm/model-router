"use client";

import { useRef, useEffect, useMemo, useId, useState } from "react";

export type Strategy = "balanced" | "cheapest" | "fastest" | "custom";
type PickerView = "strategy" | "score" | "selected";

interface Candidate {
  id: string;
  name: string;
  short: string;
  provider: string;
  cost: number;
  latency: number;
  capability: number;
  color: string;
}

interface StrategyConfig {
  id: Strategy;
  label: string;
  short: string;
  summary: string;
  highlight: string;
  candidates: Array<{ id: string; weight: number }>;
}

const CANDIDATES: Candidate[] = [
  { id: "m1", name: "ChatGPT Astra", short: "Astra", provider: "OpenAI", cost: 0.9, latency: 210, capability: 92, color: "var(--energy-0)" },
  { id: "m2", name: "ChatGPT Sol", short: "Sol", provider: "OpenAI", cost: 0.5, latency: 70, capability: 84, color: "var(--energy-2)" },
  { id: "m3", name: "Claude Opus", short: "Opus", provider: "Anthropic", cost: 1.4, latency: 340, capability: 96, color: "var(--energy-1)" },
  { id: "m4", name: "Claude Sonnet", short: "Sonnet", provider: "Anthropic", cost: 0.35, latency: 120, capability: 80, color: "var(--energy-3)" },
  { id: "m5", name: "Claude Haiku", short: "Haiku", provider: "Anthropic", cost: 0.08, latency: 38, capability: 55, color: "var(--energy-4)" },
  { id: "m6", name: "Gemini 4 Argon", short: "Argon", provider: "Google", cost: 1.15, latency: 280, capability: 94, color: "var(--energy-0)" },
];

const STRATEGIES: StrategyConfig[] = [
  {
    id: "balanced",
    label: "Balanced",
    short: "Fit first",
    summary: "Scores cost, latency, and capability together. The candidate with the best all-around fit wins.",
    highlight: "Best composite fit",
    candidates: [
      { id: "m1", weight: 0.92 },
      { id: "m5", weight: 0.31 },
      { id: "m2", weight: 0.54 },
      { id: "m4", weight: 0.36 },
      { id: "m6", weight: 0.71 },
      { id: "m3", weight: 0.58 },
    ],
  },
  {
    id: "cheapest",
    label: "Cheapest",
    short: "Cost first",
    summary: "Picks the cheapest viable candidate whose capability clears the task threshold.",
    highlight: "Lowest cost, in budget",
    candidates: [
      { id: "m4", weight: 0.96 },
      { id: "m5", weight: 0.73 },
      { id: "m2", weight: 0.42 },
      { id: "m1", weight: 0.30 },
      { id: "m6", weight: 0.24 },
      { id: "m3", weight: 0.18 },
    ],
  },
  {
    id: "fastest",
    label: "Fastest",
    short: "Latency first",
    summary: "Ranks by expected latency when the task fits the model. Speed is the first filter, capability second.",
    highlight: "Lowest expected latency",
    candidates: [
      { id: "m5", weight: 0.91 },
      { id: "m2", weight: 0.78 },
      { id: "m4", weight: 0.55 },
      { id: "m1", weight: 0.44 },
      { id: "m6", weight: 0.33 },
      { id: "m3", weight: 0.22 },
    ],
  },
  {
    id: "custom",
    label: "Custom policy",
    short: "You decide",
    summary: "Your own weighting, caps, and filters. The static policy stays readable and auditable.",
    highlight: "Your rules, explained",
    candidates: [
      { id: "m6", weight: 0.88 },
      { id: "m1", weight: 0.62 },
      { id: "m3", weight: 0.41 },
      { id: "m2", weight: 0.38 },
      { id: "m4", weight: 0.27 },
      { id: "m5", weight: 0.14 },
    ],
  },
];

type HomeRouterSceneProps = {
  strategy: Strategy;
  onStrategyChange: (s: Strategy) => void;
};

export function HomeRouterScene({ strategy, onStrategyChange }: HomeRouterSceneProps) {
  const seq = useRef<number | null>(null);
  const raf = useRef<number | null>(null);
  const sectionRef = useRef<HTMLElement | null>(null);
  const reduced = useRef(false);
  const inner = useRef<HTMLDivElement | null>(null);
  const traceId = useId();

  const [codeLang, setCodeLang] = useState<"curl" | "ts" | "py">("curl");
  const config = useMemo(() => STRATEGIES.find((s) => s.id === strategy)!, [strategy]);

  type ScoredCandidate = Candidate & { weight: number; score: number };

  const scored = useMemo((): ScoredCandidate[] => {
    const cap = 92;
    return CANDIDATES.map((c) => {
      const cfg = config.candidates.find((x) => x.id === c.id);
      const w = cfg?.weight ?? 0;
      const costScore = 1 - Math.min(1, c.cost / 1.6);
      const latScore = 1 - Math.min(1, c.latency / 400);
      const capScore = Math.min(1, c.capability / cap);
      const raw =
        strategy === "balanced"
          ? 0.35 * capScore + 0.30 * latScore + 0.35 * costScore
          : strategy === "cheapest"
          ? 0.6 * costScore + 0.2 * capScore + 0.2 * latScore
          : strategy === "fastest"
          ? 0.6 * latScore + 0.25 * capScore + 0.15 * costScore
          : 0.45 * capScore + 0.3 * latScore + 0.25 * costScore;
      return { ...c, weight: w, score: Math.round(raw * 100) };
    });
  }, [strategy, config]);

  const winner = scored.reduce<ScoredCandidate | null>((acc, cur) => (cur.score > (acc?.score ?? -1) ? cur : acc), null);
  const view: PickerView =
    strategy === "fastest" ? "selected" : strategy === "cheapest" ? "score" : "strategy";

  useEffect(() => {
    reduced.current = window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches ?? false;
  }, []);

  useEffect(() => {
    if (reduced.current) return;
    seq.current = 0;
    function step() {
      seq.current = (seq.current ?? 0) + 1;
      if (seq.current !== null && inner.current) {
        const rail = inner.current.querySelector<SVGElement>('[data-rail]');
        const flow = inner.current.querySelector<SVGElement>('[data-flow]');
        if (rail) {
          const dx = 60 * Math.sin((seq.current * 0.012) * Math.PI * 2);
          rail.style.transform = `translateX(${dx}px)`;
        }
        if (flow) {
          flow.style.strokeDashoffset = String(((seq.current * 3) % 280) - 280);
          flow.style.opacity = String(0.1 + 0.25 * (0.5 + 0.5 * Math.sin((seq.current * 0.04) * Math.PI)));
        }
      }
      raf.current = requestAnimationFrame(step);
    }
    raf.current = requestAnimationFrame(step);
    return () => {
      if (raf.current !== null) cancelAnimationFrame(raf.current);
    };
  }, []);

  useEffect(() => {
    const pin = sectionRef.current?.querySelector<HTMLElement>('[data-pin]');
    if (!pin || reduced.current) return;
    pin.style.animationPlayState = "running";
  }, [strategy]);

  const codeSamples: Record<Strategy, { curl: string; ts: string; py: string }> = {
    balanced: {
      curl: `curl https://router.example/chat/completions \\
  -H "Authorization: Bearer \\$MODELROUTER_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{
    "model": "router/balanced",
    "messages": [{ "role": "user", "content": "Summarize this thread" }]
  }'`,
      ts: `import OpenAI from "openai";

const oai = new OpenAI({
  baseURL: "https://router.example/v1",
  apiKey: process.env.MODELROUTER_KEY,
});

const res = await oai.chat.completions.create({
  model: "router/balanced",
  messages: [{ role: "user", content: "Summarize this thread" }],
});

console.log(res.choices[0].message);
// trace available on the response headers`,
      py: `from openai import OpenAI

client = OpenAI(
    base_url="https://router.example/v1",
    api_key=os.environ["MODELROUTER_KEY"],
)

res = client.chat.completions.create(
    model="router/balanced",
    messages=[{"role": "user", "content": "Summarize this thread"}],
)

print(res.choices[0].message)`,
    },
    cheapest: {
      curl: `curl https://router.example/chat/completions \\
  -H "Authorization: Bearer \\$MODELROUTER_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{
    "model": "router/cheap",
    "messages": [{ "role": "user", "content": "Draft reply" }]
  }'`,
      ts: `const res = await oai.chat.completions.create({
  model: "router/cheap",
  messages: [{ role: "user", content: "Draft reply" }],
});`,
      py: `res = client.chat.completions.create(
    model="router/cheap",
    messages=[{"role": "user", "content": "Draft reply"}],
)`,
    },
    fastest: {
      curl: `curl https://router.example/chat/completions \\
  -H "Authorization: Bearer \\$MODELROUTER_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{
    "model": "router/fast",
    "messages": [{ "role": "user", "content": "Look this up" }]
  }'`,
      ts: `const res = await oai.chat.completions.create({
  model: "router/fast",
  messages: [{ role: "user", content: "Look this up" }],
});`,
      py: `res = client.chat.completions.create(
    model="router/fast",
    messages=[{"role": "user", "content": "Look this up"}],
)`,
    },
    custom: {
      curl: `curl https://router.example/chat/completions \\
  -H "Authorization: Bearer \\$MODELROUTER_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{
    "model": "router/custom",
    "routing": { "costCap": 1.0, "latTarget": 200 },
    "messages": [{ "role": "user", "content": "Plan the next step" }]
  }'`,
      ts: `const res = await oai.chat.completions.create({
  model: "router/custom",
  routing: { costCap: 1.0, latTarget: 200 },
  messages: [{ role: "user", content: "Plan the next step" }],
});`,
      py: `res = client.chat.completions.create(
    model="router/custom",
    routing={"costCap": 1.0, "latTarget": 200},
    messages=[{"role": "user", "content": "Plan the next step"}],
)`,
    },
  };

  const current = codeSamples[strategy];

  return (
    <section className="scene scene--router" ref={sectionRef} aria-labelledby="router-title">
      <div className="scene__rail" data-pin>
        <div className="scene__rail-strip" aria-hidden="true">
          <span className="scene__rail-tag">Scene 02</span>
          <span className="scene__rail-line" data-rail />
          <span className="scene__rail-flow" data-flow aria-hidden="true" />
        </div>

        <div className="router-scene">
          <div className="router-scene__head">
            <div className="scene__eyebrow">The routing experience</div>
            <h2 id="router-title" className="router-scene__title">
              One gateway. Many routing styles.
            </h2>
            <p className="router-scene__sub">
              Point any OpenAI SDK at Adaptive ModelPilot and pick a routing strategy that
              matches your workload — balanced, cheapest, fastest, or a custom policy
              you control.
            </p>
          </div>

          <div className="router-scene__grid">
            <div className="router-scene__strategy" role="radiogroup" aria-label="Routing strategy">
              <div className="router-scene__strategy-list">
                {STRATEGIES.map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    role="radio"
                    aria-checked={strategy === s.id}
                    className={`router-strategy ${strategy === s.id ? "router-strategy--active" : ""}`}
                    onClick={() => onStrategyChange(s.id)}
                  >
                    <span className="router-strategy__dot" data-strategy-dot style={{ background: s.id === "balanced" ? "var(--energy-0)" : s.id === "cheapest" ? "var(--energy-3)" : s.id === "fastest" ? "var(--energy-2)" : "var(--energy-1)" }} />
                    <span className="router-strategy__label">{s.label}</span>
                    <span className="router-strategy__short">{s.short}</span>
                  </button>
                ))}
              </div>

              <div className="router-scene__summary" data-strategy-summary>
                <p className="router-strategy__desc">{config.summary}</p>
                <p className="router-strategy__pill">{config.highlight}</p>
              </div>
            </div>

            <div className="router-scene__viz">
              <div className="router-viz">
                <div className="router-viz__grid" aria-hidden="true" />

                <svg
                  viewBox="0 0 560 360"
                  className="router-viz__svg"
                  preserveAspectRatio="xMidYMid meet"
                  role="img"
                  aria-label="Candidate model routing visualization"
                >
                  <defs>
                    <linearGradient id={`rg-${traceId}`} x1="0" y1="0" x2="1" y2="0">
                      <stop offset="0%" style={{ stopColor: "var(--energy-0)" }} stopOpacity="0.18" />
                      <stop offset="100%" style={{ stopColor: "var(--energy-0)" }} stopOpacity="0.02" />
                    </linearGradient>
                    <radialGradient id={`rn-${traceId}`} cx="50%" cy="50%" r="50%">
                      <stop offset="0%" stopColor="rgba(255,255,255,0.5)" />
                      <stop offset="100%" stopColor="rgba(255,255,255,0)" />
                    </radialGradient>
                    <filter id={`rf-${traceId}`} x="-40%" y="-40%" width="180%" height="180%">
                      <feGaussianBlur stdDeviation="3" />
                    </filter>
                  </defs>

                  <g data-canvas-bg>
                    <rect x="0" y="0" width="560" height="360" fill={`url(#rg-${traceId})`} />
                    <text x="280" y="32" textAnchor="middle" fill="rgba(255,255,255,0.32)" fontSize="10" letterSpacing="0.12em" fontFamily="inherit">CANDIDATE SCORES</text>
                  </g>

                  <g className="router-viz__nodes">
                    {scored.map((c, i) => {
                      const isActive = c.id === winner?.id;
                      return (
                        <g
                          key={c.id}
                          transform={`translate(${30 + i * 88}, ${110})`}
                          className={`router-node ${isActive ? "router-node--active" : ""}`}
                          style={{
                            opacity: isActive || view === "selected" ? 1 : 0.55,
                            transition: "opacity 0.4s cubic-bezier(0.2,0,0,1)",
                            transform: isActive ? `translate(${30 + i * 88}px, ${80}px)` : `translate(${30 + i * 88}px, ${110}px)`,
                          }}
                        >
                          <circle
                            r="19"
                            fill="rgba(18,20,26,0.7)"
                            stroke={c.color}
                            strokeWidth={isActive ? 2 : 1}
                            className="router-node__ring"
                          />
                          <circle r="19" fill={`url(#rn-${traceId})`} opacity={isActive ? 0.5 : 0.18} />
                          <text y={34} textAnchor="middle" fill="rgba(255,255,255,0.95)" fontSize="9.5" fontWeight="500" fontFamily="inherit">{c.short}</text>
                          <text y={46} textAnchor="middle" fill="rgba(255,255,255,0.5)" fontSize="8.5" fontFamily="inherit">{c.provider}</text>
                          {isActive && (
                            <g transform="translate(0 -30)">
                              <rect x="-18" y="-9" width="36" height="18" rx="5" fill={c.color} opacity="0.9" />
                              <text y="4" textAnchor="middle" fill="rgba(18,20,26,0.9)" fontSize="9.5" fontWeight="600" fontFamily="inherit">{c.score}</text>
                            </g>
                          )}
                        </g>
                      );
                    })}
                  </g>

                  <g opacity="0.45" className="router-viz__bars">
                    {scored.map((c, i) => {
                      const sc = scored.find((x) => x.id === c.id)!;
                      const h = Math.max(8, (sc.score / 100) * 110);
                      const x = 30 + i * 88;
                      return (
                        <g key={c.id} style={{ transform: `translateX(${x}px)`, transition: "height 0.5s cubic-bezier(0.2,0,0,1), opacity 0.4s", height: `${h}px` }}>
                          <rect x={48} y={300 - h} width="36" height={h} rx="6" fill={c.color} opacity="0.14" />
                          <rect x={48} y={300 - h} width="36" height="3" rx="1.5" fill={c.color} opacity="0.5" />
                          <text x={66} y={314} textAnchor="middle" fill="rgba(255,255,255,0.6)" fontSize="9" fontFamily="inherit">{sc.cost.toFixed(2)}</text>
                        </g>
                      );
                    })}
                  </g>

                  <g opacity={winner ? 0.9 : 0.25}>
                    {winner && (
                      <path d={`M ${30 + scored.findIndex((c) => c.id === winner.id) * 88 + 12} 80 Q 280 110 280 60`} fill="none" stroke={winner.color} strokeWidth={2.2} />
                    )}
                  </g>
                </svg>

                <div className="router-viz__winner" data-winner>
                  {winner ? (
                    <div className="router-winner" style={{ "--winner-color": winner.color } as React.CSSProperties}>
                      <span className="router-winner__label">Selected</span>
                      <span className="router-winner__name">{winner.name}</span>
                      <span className="router-winner__prov">{winner.provider} · <span className="router-winner__score">{winner.score}</span></span>
                    </div>
                  ) : (
                    <span className="router-winner__empty">Press a strategy</span>
                  )}
                </div>
              </div>
            </div>
          </div>

          <div className="router-scene__code">
            <div className="code-tabs" role="tablist" aria-label="Code language">
              {(["curl", "ts", "py"] as const).map((lang) => (
                <button
                  key={lang}
                  type="button"
                  role="tab"
                  className={`code-tab ${codeLang === lang ? "code-tab--active" : ""}`}
                  aria-selected={codeLang === lang}
                  onClick={() => setCodeLang(lang)}
                >
                  {lang === "curl" ? "curl" : lang === "ts" ? "TypeScript" : "Python"}
                </button>
              ))}
            </div>
            <pre className="code-block" tabIndex={0}>{current[codeLang]}</pre>
            <div className="router-code-meta">
              <span className="badge">Illustrative example</span>
              <span className="router-code-meta__note">No API call is executed on this page.</span>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
