"use client";

import { useRef, useEffect, useId } from "react";

type Approach = "static" | "learned";

interface Node {
  id: string;
  label: string;
  sub: string;
  color: string;
  y: number;
  x: number;
}

const STATIC_NODES: Node[] = [
  { id: "request", label: "Request", sub: "OpenAI-compatible", color: "var(--energy-0)", y: 60, x: 120 },
  { id: "candidates", label: "Candidates", sub: "Catalog filtered", color: "var(--energy-1)", y: 140, x: 300 },
  { id: "score", label: "Rule-based scoring", sub: "Cost · Latency · Capability", color: "var(--energy-2)", y: 220, x: 480 },
  { id: "winner", label: "Selected model", sub: "Explainable decision", color: "var(--energy-3)", y: 300, x: 660 },
];

const LEARNED_NODES: Node[] = [
  { id: "log", label: "Logged features", sub: "Past routing decisions", color: "var(--energy-4)", y: 60, x: 120 },
  { id: "ranker", label: "Trained ranker", sub: "Same Router interface", color: "var(--energy-0)", y: 140, x: 300 },
  { id: "rank", label: "Candidate ranking", sub: "Learned preference order", color: "var(--energy-1)", y: 220, x: 480 },
  { id: "fallback", label: "Router interface", sub: "Static policy stays fallback", color: "var(--energy-2)", y: 300, x: 660 },
];

export function HomeStaticVsLearnedScene() {
  const seq = useRef<number | null>(null);
  const raf = useRef<number | null>(null);
  const reduced = useRef(false);
  const flowId = useId();

  useEffect(() => {
    reduced.current = window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches ?? false;
  }, []);

  useEffect(() => {
    if (reduced.current) return;
    seq.current = 0;
    function step() {
      seq.current = (seq.current ?? 0) + 1;
      if (seq.current !== null) {
        const t = (seq.current % 200) / 200;
        const pulse = 0.5 + 0.5 * Math.sin(t * Math.PI * 2);
        document.querySelectorAll<SVGElement>("[data-static-pulse]").forEach((el, i) => {
          const delay = (i % 4) * 0.25;
          const v = 0.5 + 0.5 * Math.sin((t + delay) * Math.PI * 2);
          el.style.opacity = String(0.18 + 0.4 * v);
        });
        document.querySelectorAll<SVGElement>("[data-learned-pulse]").forEach((el, i) => {
          const delay = (i % 4) * 0.25;
          const v = 0.5 + 0.5 * Math.cos((t + delay) * Math.PI * 2);
          el.style.opacity = String(0.12 + 0.3 * v);
        });
      }
      raf.current = requestAnimationFrame(step);
    }
    raf.current = requestAnimationFrame(step);
    return () => {
      if (raf.current !== null) cancelAnimationFrame(raf.current);
    };
  }, []);

  const cards = [
    {
      approach: "static",
      title: "Static policy",
      body: "A rules-based router that ranks providers by cost, latency, and capability. No model calls your prompt — just a decision you can audit.",
      tag: "Deterministic",
      tagColor: "var(--energy-0)",
    },
    {
      approach: "learned",
      title: "Learned router",
      body: "A ranker trained on logged routing features, behind the same Router interface. The static policy stays the safe fallback.",
      tag: "Smarter over time",
      tagColor: "var(--energy-4)",
    },
  ] as const;

  return (
    <section className="scene scene--static" aria-labelledby="static-title">
      <div className="scene__rail" data-rail-static>
        <span className="scene__rail-tag">Scene 03</span>
        <span className="scene__rail-line" data-rail-static-line />
      </div>

      <div className="static-scene">
        <div className="static-scene__head">
          <div className="scene__eyebrow">Deterministic first. Smarter over time.</div>
          <h2 id="static-title" className="static-scene__title">
            Two routing approaches. One Router interface.
          </h2>
          <p className="static-scene__sub">
            Start with a rules-based router you can audit today. Bring in a learned
            ranker later behind the same interface — the static policy remains the
            safe fallback either way.
          </p>
        </div>

        <div className="static-scene__cards">
          {cards.map((card) => (
            <article key={card.approach}          className={`static-card ${card.approach === "static" ? "static-card--active" : ""}`}>
              <span className="static-card__tag" style={{ color: card.tagColor, background: `${card.tagColor}22` }}>{card.tag}</span>
              <h3 className="static-card__title">{card.title}</h3>
              <p className="static-card__body">{card.body}</p>
              <div className="static-card__viz">
                {card.approach === "static" ? (
                  <svg viewBox="0 0 240 120" className="static-viz" aria-hidden="true">
                    <defs>
                      <linearGradient id={`ss-${flowId}`} x1="0" y1="0" x2="1" y2="0">
                        <stop offset="0%" style={{ stopColor: "var(--energy-0)" }} stopOpacity="0.15" />
                        <stop offset="100%" style={{ stopColor: "var(--energy-0)" }} stopOpacity="0.4" />
                      </linearGradient>
                    </defs>
                    <g transform="translate(20 20)">
                      <circle cx="40" cy="40" r="16" fill="rgba(18,20,26,0.7)" stroke="var(--energy-0)" strokeWidth="1.25" />
                      <text x="40" y="44" textAnchor="middle" fill="rgba(255,255,255,0.9)" fontSize="9" fontFamily="inherit">Req</text>
                      <path d="M 56 40 L 100 40" stroke="var(--energy-0)" strokeWidth="1.5" strokeDasharray="3 4" opacity="0.6" />
                      <circle cx="120" cy="40" r="16" fill="rgba(18,20,26,0.7)" stroke="var(--energy-1)" strokeWidth="1.25" />
                      <text x="120" y="44" textAnchor="middle" fill="rgba(255,255,255,0.9)" fontSize="9" fontFamily="inherit">Cand</text>
                      <path d="M 136 40 L 180 40" stroke="var(--energy-1)" strokeWidth="1.5" strokeDasharray="3 4" opacity="0.6" />
                      <circle cx="200" cy="40" r="16" fill="rgba(18,20,26,0.7)" stroke="var(--energy-2)" strokeWidth="1.25" />
                      <text x="200" y="44" textAnchor="middle" fill="rgba(255,255,255,0.9)" fontSize="9" fontFamily="inherit">Pick</text>
                    </g>
                  </svg>
                ) : (
                  <svg viewBox="0 0 240 120" className="static-viz" aria-hidden="true">
                    <defs>
                      <linearGradient id={`sl-${flowId}`} x1="0" y1="0" x2="1" y2="0">
                        <stop offset="0%" style={{ stopColor: "var(--energy-4)" }} stopOpacity="0.15" />
                        <stop offset="100%" style={{ stopColor: "var(--energy-4)" }} stopOpacity="0.4" />
                      </linearGradient>
                    </defs>
                    <g transform="translate(20 20)">
                      <circle cx="40" cy="40" r="16" fill="rgba(18,20,26,0.7)" stroke="var(--energy-4)" strokeWidth="1.25" />
                      <text x="40" y="44" textAnchor="middle" fill="rgba(255,255,255,0.9)" fontSize="9" fontFamily="inherit">Log</text>
                      <path d="M 56 40 L 100 40" stroke="var(--energy-4)" strokeWidth="1.5" strokeDasharray="3 4" opacity="0.6" />
                      <circle cx="120" cy="40" r="16" fill="rgba(18,20,26,0.7)" stroke="var(--energy-0)" strokeWidth="1.25" />
                      <text x="120" y="44" textAnchor="middle" fill="rgba(255,255,255,0.9)" fontSize="9" fontFamily="inherit">Rank</text>
                      <path d="M 136 40 L 180 40" stroke="var(--energy-1)" strokeWidth="1.5" strokeDasharray="3 4" opacity="0.6" />
                      <circle cx="200" cy="40" r="16" fill="rgba(18,20,26,0.7)" stroke="var(--energy-2)" strokeWidth="1.25" />
                      <text x="200" y="44" textAnchor="middle" fill="rgba(255,255,255,0.9)" fontSize="9" fontFamily="inherit">Use</text>
                    </g>
                  </svg>
                )}
              </div>
            </article>
          ))}
        </div>

        <div className="static-scene__flow">          <svg
            viewBox="0 0 780 360"
            className="static-flow__svg"
            preserveAspectRatio="xMidYMid meet"
            role="img"
            aria-label="Static policy and learned router flows"
          >
            <defs>
              <linearGradient id={`sf-bg-${flowId}`} x1="0" y1="0" x2="1" y2="0">
                <stop offset="0%" stopColor="rgba(255,255,255,0.03)" />
                <stop offset="100%" stopColor="rgba(255,255,255,0.08)" />
              </linearGradient>
              <linearGradient id={`sf-path-${flowId}`} x1="0" y1="0" x2="1" y2="0">
                <stop offset="0%" style={{ stopColor: "var(--energy-0)" }} stopOpacity="0.1" />
                <stop offset="50%" style={{ stopColor: "var(--energy-0)" }} stopOpacity="0.45" />
                <stop offset="100%" style={{ stopColor: "var(--energy-0)" }} stopOpacity="0.1" />
              </linearGradient>
              <radialGradient id={`sf-node-${flowId}`} cx="50%" cy="50%" r="50%">
                <stop offset="0%" stopColor="rgba(255,255,255,0.55)" />
                <stop offset="100%" stopColor="rgba(255,255,255,0)" />
              </radialGradient>            </defs>

            <rect x="0" y="0" width="780" height="360" fill={`url(#sf-bg-${flowId})`} />

            <g className="static-flow__nodes">
              {STATIC_NODES.map((n) => (
                <g key={n.id} transform={`translate(${n.x} ${n.y})`} data-static-pulse>
                  <circle r="26" fill={`url(#sf-node-${flowId})`} opacity="0.3" />
                  <circle r="18" fill="rgba(18,20,26,0.7)" stroke={n.color} strokeWidth="1.25" />
                  <text y="-28" textAnchor="middle" fill="rgba(255,255,255,0.95)" fontSize="11" fontWeight="500" fontFamily="inherit">{n.label}</text>
                  <text y="34" textAnchor="middle" fill="rgba(255,255,255,0.5)" fontSize="9" fontFamily="inherit">{n.sub}</text>
                </g>
              ))}
            </g>

            <g opacity="0.85">
              <path d="M 140 80 Q 230 110 320 180 T 500 260 T 680 320" fill="none" stroke="rgba(255,255,255,0.5)" strokeWidth="2" strokeLinecap="round" />
              <circle r="4" fill="rgba(255,255,255,0.9)" opacity="0.9">
                <animateMotion dur="4s" repeatCount="indefinite" path="M 140 80 Q 230 110 320 180 T 500 260 T 680 320" />
              </circle>
            </g>

            <g opacity="0.65">
              <path d="M 140 80 Q 210 110 290 160 T 470 240 T 660 310" fill="none" stroke="rgba(80,120,255,0.9)" strokeWidth="2" strokeLinecap="round" opacity="0.7" />
              <circle r="4" fill="rgba(80,120,255,0.9)" opacity="0.9">
                <animateMotion dur="4s" begin="0.5s" repeatCount="indefinite" path="M 140 80 Q 210 110 290 160 T 470 240 T 660 310" />
              </circle>
            </g>            <g className="static-flow__legend">
              <rect x="40" y="340" width="180" height="14" rx="7" fill="rgba(255,255,255,0.06)" />
              <rect x="240" y="340" width="180" height="14" rx="7" fill="rgba(255,255,255,0.06)" />
              <text x="50" y="352" fill="rgba(255,255,255,0.7)" fontSize="10" fontFamily="inherit">Static policy flow</text>
              <text x="250" y="352" fill="rgba(255,255,255,0.7)" fontSize="10" fontFamily="inherit">Learned router flow</text>
            </g>
          </svg>
        </div>

        <div className="static-scene__note">
          <span className="badge">Same interface</span>
          <p className="static-scene__note-text">
            The learned ranker plugs into the same Router interface. The static policy
            stays the safe default whenever the learned path is unavailable.
          </p>
        </div>          </div>
    </section>
  );
}


