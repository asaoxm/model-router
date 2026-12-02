"use client";

import { useRef, useEffect, useMemo, useId, useState } from "react";

const TRACE_STEPS = [
  {
    key: "request",
    label: "Request",
    head: "Incoming request",
    body: "A chat completion arrives on the single OpenAI-compatible endpoint. The router sees the model, the policy, and the request shape — not the prompt.",
    tag: "INCOMING",
    tagColor: "var(--energy-0)",
  },
  {
    key: "policy",
    label: "Policy",
    head: "Routing strategy",
    body: "The request is tagged with a routing variant — balanced, cheapest, fastest, or a custom policy you configured. The same interface handles all four.",
    tag: "POLICY",
    tagColor: "var(--energy-1)",
  },
  {
    key: "candidates",
    label: "Candidates",
    head: "Candidate pool",
    body: "The catalog is filtered to models that can serve the request. In this example the pool is four flagship models across three providers.",
    tag: "POOL",
    tagColor: "var(--energy-2)",
  },
  {
    key: "scoring",
    label: "Scoring",
    head: "How each candidate scored",
    body: "Every candidate is scored against the selected policy: cost, latency, and capability fit. The scores are real numbers, not vibes.",
    tag: "SCORES",
    tagColor: "var(--energy-3)",
  },
  {
    key: "winner",
    label: "Winner",
    head: "Selected model",
    body: "The highest-scoring candidate wins. The trace records why: the scores, the trade-offs, and what it would have taken for another model to win.",
    tag: "SELECTED",
    tagColor: "var(--energy-0)",
    winner: true,
  },
  {
    key: "fallback",
    label: "Fallback",
    head: "What happens next",
    body: "If the winner is unavailable, the router falls back to the next-best candidate and re-evaluates. Every fallback is part of the trace too.",
    tag: "FALLBACK",
    tagColor: "var(--energy-4)",
  },
];

const SCORES = [
  { id: "m1", name: "Claude Opus", provider: "Anthropic", score: 91, color: "var(--energy-0)" },
  { id: "m3", name: "ChatGPT Astra", provider: "OpenAI", score: 74, color: "var(--energy-1)" },
  { id: "m2", name: "Gemini 4 Argon", provider: "Google", score: 62, color: "var(--energy-2)" },
  { id: "m4", name: "Claude Sonnet", provider: "Anthropic", score: 48, color: "var(--energy-3)" },
];

const FALLBACK_PATH = [
  { from: "Claude Opus", to: "ChatGPT Astra", reason: "availability" },
  { from: "ChatGPT Astra", to: "Gemini 4 Argon", reason: "cost cap" },
  { from: "Gemini 4 Argon", to: "Claude Sonnet", reason: "capability floor" },
];

export function HomeTraceScene() {
  const seq = useRef<number | null>(null);
  const raf = useRef<number | null>(null);
  const reduced = useRef(false);
  const traceId = useId();
  const [revealed, setRevealed] = useState(0);

  const routePath = useMemo(() => {
    const pts = [
      { x: 120, y: 260 },
      { x: 240, y: 180 },
      { x: 400, y: 220 },
      { x: 560, y: 160 },
    ];
    return pts.map((p, i) => `${i === 0 ? "M" : "L"}${p.x} ${p.y}`).join(" ");
  }, []);

  useEffect(() => {
    reduced.current = window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches ?? false;
  }, []);

  useEffect(() => {
    if (reduced.current) {
      setRevealed(TRACE_STEPS.length);
      return;
    }
    const interval = window.setInterval(() => {
      setRevealed((value) => {
        if (value >= TRACE_STEPS.length) {
          window.clearInterval(interval);
          return value;
        }
        return value + 1;
      });
    }, 700);
    return () => window.clearInterval(interval);
  }, []);

  useEffect(() => {
    if (reduced.current) return;
    seq.current = 0;
    function step() {
      seq.current = (seq.current ?? 0) + 1;
      if (seq.current !== null) {
        const t = (seq.current % 120) / 120;
        const phase = Math.floor(seq.current / 120) % 3;
        const bg = document.querySelector<HTMLElement>('[data-trace-bg]');
        if (bg) {
          const hue = [0, 1, 3][phase] ?? 0;
          bg.style.setProperty("--scene-hue-sat", "var(--energy-0)");
          bg.style.background = `radial-gradient(ellipse 70% 60% at 70% 30%, rgba(79,125,255,${0.06 + 0.08 * (0.5 + 0.5 * Math.sin(t * Math.PI * 2))}), rgba(169,122,255,${0.04 + 0.05 * (0.5 + 0.5 * Math.cos(t * Math.PI * 2 + 1))}), transparent 70%)`;
        }
      }
      raf.current = requestAnimationFrame(step);
    }
    raf.current = requestAnimationFrame(step);
    return () => {
      if (raf.current !== null) cancelAnimationFrame(raf.current);
    };
  }, []);

  return (
    <section className="scene scene--trace" aria-labelledby="trace-title">
      <div className="trace-scene">
        <div className="scene__rail" data-trace-rail>
          <span className="scene__rail-tag">Scene 04</span>
          <span className="scene__rail-line" data-trace-line />
        </div>

        <div className="trace-scene__head">
          <div className="scene__eyebrow">Explainable routing traces</div>
          <h2 id="trace-title" className="trace-scene__title">
            Every decision has a reason.
          </h2>
          <p className="trace-scene__sub">
            Every request carries a routing decision you can read: which model was
            scored, why it won, and what the alternatives were.
          </p>
          <div className="trace-scene__disclaimer">
            <span className="badge">Illustrative trace</span>
            <span className="trace-scene__disclaimer-note">A representative example, not a live request log.</span>
          </div>
        </div>

        <div className="trace-scene__stage">
          <div className="trace-network">
            <svg
              viewBox="0 0 680 360"
              className="trace-network__svg"
              preserveAspectRatio="xMidYMid meet"
              role="img"
              aria-label="Routing trace network diagram"
            >
              <defs>
                <linearGradient id={`tr-bg-${traceId}`} x1="0" y1="0" x2="1" y2="0">
                  <stop offset="0%" stopColor="rgba(255,255,255,0.03)" />
                  <stop offset="100%" stopColor="rgba(255,255,255,0.07)" />
                </linearGradient>
                <linearGradient id={`tr-path-${traceId}`} x1="0" y1="0" x2="1" y2="0">
                  <stop offset="0%" style={{ stopColor: "var(--energy-0)" }} stopOpacity="0.15" />
                  <stop offset="50%" style={{ stopColor: "var(--energy-0)" }} stopOpacity="0.55" />
                  <stop offset="100%" style={{ stopColor: "var(--energy-0)" }} stopOpacity="0.15" />
                </linearGradient>
                <radialGradient id={`tr-node-${traceId}`} cx="50%" cy="50%" r="50%">
                  <stop offset="0%" stopColor="rgba(255,255,255,0.6)" />
                  <stop offset="100%" stopColor="rgba(255,255,255,0)" />
                </radialGradient>
              </defs>

              <rect x="0" y="0" width="680" height="360" fill={`url(#tr-bg-${traceId})`} />

              <g className="trace-network__nodes">
                {[
                  { id: "req", label: "REQUEST IN", x: 80, y: 260 },
                  { id: "pol", label: "POLICY", x: 220, y: 180 },
                  { id: "cand", label: "CANDIDATES", x: 380, y: 220 },
                  { id: "win", label: "SELECTED", x: 540, y: 160 },
                ].map((n) => (
                  <g key={n.id} transform={`translate(${n.x} ${n.y})`}>
                    <circle r="30" fill={`url(#tr-node-${traceId})`} opacity="0.25" />
                    <circle r="22" fill="rgba(18,20,26,0.75)" stroke="rgba(255,255,255,0.14)" strokeWidth="1" />
                    <circle r="9" fill={`url(#tr-node-${traceId})`} opacity="0.4" />
                    <text y="44" textAnchor="middle" fill="rgba(255,255,255,0.55)" fontSize="10" letterSpacing="0.1em" fontFamily="inherit">{n.label}</text>
                  </g>
                ))}
              </g>

              <g opacity={revealed >= 4 ? 1 : 0.15} className="trace-network__path">
                <path d={routePath} fill="none" stroke={`url(#tr-path-${traceId})`} strokeWidth="2" strokeLinecap="round" />
                <circle r="4" fill="var(--energy-0)" opacity="0.9">
                  <animateMotion dur="3s" repeatCount="indefinite" path={routePath} />
                </circle>
              </g>

              <g className="trace-network__fallback" opacity={revealed >= 5 ? 0.85 : 0.12}>
                {FALLBACK_PATH.map((edge, i) => (
                  <g key={i}>
                    <path
                      d={`M ${80 + i * 180} 260 Q ${140 + i * 160} 220 ${220 + i * 160} 180`}
                      fill="none"
                      stroke="rgba(255,183,90,0.4)"
                      strokeWidth="1.25"
                      strokeDasharray="3 6"
                    />
                    <text
                      x={140 + i * 160}
                      y={232 - i * 12}
                      textAnchor="middle"
                      fill="rgba(255,255,255,0.5)"
                      fontSize="9"
                      fontFamily="inherit"
                    >
                      {edge.reason}
                    </text>
                  </g>
                ))}
              </g>
            </svg>
          </div>

          <div className="trace-list" role="list" aria-label="Trace steps">
            {TRACE_STEPS.map((step, idx) => {
              const open = revealed > idx;
              const delay = idx * 0.09;
              return (
                <div
                  key={step.key}
                  role="listitem"
                  className={`trace-step ${open ? "trace-step--open" : ""}`}
                  style={{ transitionDelay: `${delay}s` }}
                >
                  <div className="trace-step__marker" data-step-marker style={{ background: `radial-gradient(circle at 50% 50%, ${step.tagColor}, transparent 70%)` }} />
                  <div className="trace-step__body">
                    <div className="trace-step__tag" style={{ color: step.tagColor }}>{step.tag}</div>
                    <h3 className="trace-step__head">{step.head}</h3>
                    <p className="trace-step__body-text">{step.body}</p>
                    {step.winner && (
                      <div className="trace-winner" data-winner>
                        <div className="trace-winner__scores">
                          {SCORES.map((s) => (
                            <div key={s.id} className={`trace-score ${s.id === "m1" ? "trace-score--winner" : ""}`} style={{ "--sc-color": s.color } as React.CSSProperties}>
                              <span className="trace-score__name">{s.name}</span>
                              <div className="trace-score__bar">
                                <div className="trace-score__fill" style={{ width: `${s.score}%`, background: s.color }} />
                              </div>
                              <span className="trace-score__val">{s.score}</span>
                            </div>
                          ))}
                        </div>
                        <p className="trace-why">
                          <span className="trace-why__label">Why this model:</span>{" "}
                          <span className="trace-why__text">Best capability fit under the cost cap. Latency inside the target band. Alternatives scored lower on the selected policy.</span>
                        </p>
                      </div>
                    )}
                    {idx === 5 && !step.winner && (
                      <div className="trace-fallback">
                        <span className="trace-fallback__title">Fallback path</span>
                        <ol className="trace-fallback__list">
                          {FALLBACK_PATH.map((e, i) => (
                            <li key={i} className="trace-fallback__item">
                              <span className="trace-fallback__arrow">→</span>
                              <span>{e.from} <span className="trace-fallback__reason">if {e.reason}</span></span>
                            </li>
                          ))}
                        </ol>
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </section>
  );
}
