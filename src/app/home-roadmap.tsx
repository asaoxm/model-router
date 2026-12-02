"use client";

import { useRef, useEffect, useId } from "react";

type PhaseId = "p1" | "p2" | "p3" | "p4";

const PHASES: Array<{
  id: PhaseId;
  phase: string;
  title: string;
  body: string;
  status: string;
  statusTone: "primary" | "neutral" | "subtle";
  x: number;
  color: string;
}> = [
  {
    id: "p1",
    phase: "Phase 1",
    title: "Static gateway",
    body: "OpenAI-compatible routes, a synced catalog, deterministic policy, explain traces, and dual runtimes.",
    status: "In progress",
    statusTone: "primary",
    x: 80,
    color: "var(--energy-0)",
  },
  {
    id: "p2",
    phase: "Phase 2",
    title: "Learned router",
    body: "A ranker trained on logged features, behind the same Router interface. Static policy stays the fallback.",
    status: "Next",
    statusTone: "neutral",
    x: 260,
    color: "var(--energy-2)",
  },
  {
    id: "p3",
    phase: "Phase 3",
    title: "Edge and cloud",
    body: "Latency and throughput probes, durable health, and bandit-style exploration with replayable seeds.",
    status: "Planned",
    statusTone: "subtle",
    x: 440,
    color: "var(--energy-3)",
  },
  {
    id: "p4",
    phase: "Phase 4",
    title: "RouterLM",
    body: "A small routing model that reads the prompt, with the static path kept as the safe default.",
    status: "Planned",
    statusTone: "subtle",
    x: 620,
    color: "var(--energy-1)",
  },
];

export function HomeRoadmapScene() {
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
        const t = (seq.current % 180) / 180;
        document.querySelectorAll<HTMLElement>("[data-rm-track]").forEach((el, i) => {
          const delay = (i % 4) * 0.12;
          const v = 0.5 + 0.5 * Math.sin((t + delay) * Math.PI * 2);
          el.style.setProperty("--rm-pulse", String(0.5 + 0.5 * v));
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
    <section className="scene scene--roadmap" aria-labelledby="roadmap-title">
      <div className="scene__rail" data-rm-rail>
        <span className="scene__rail-tag">Scene 10</span>
        <span className="scene__rail-line" data-rm-rail-line />
      </div>

      <div className="roadmap-scene">
        <div className="scene__eyebrow">Roadmap</div>
        <h2 id="roadmap-title" className="roadmap-scene__title">
          Small steps, stated plainly.
        </h2>
        <p className="roadmap-scene__sub">
          Every phase keeps the same seam: one router interface, one trace format, one
          catalog. Nothing below is presented as finished before its tests pass.
        </p>

        <div className="roadmap-scene__track">
          <svg viewBox="0 0 720 300" className="roadmap-scene__svg" preserveAspectRatio="xMidYMid meet" aria-hidden="true">
            <defs>
              <linearGradient id={`rm-line-${flowId}`} x1="0" y1="0" x2="1" y2="0">
                <stop offset="0%" style={{ stopColor: "var(--energy-0)" }} stopOpacity="0.5" />
                <stop offset="33%" style={{ stopColor: "var(--energy-2)" }} stopOpacity="0.5" />
                <stop offset="66%" style={{ stopColor: "var(--energy-3)" }} stopOpacity="0.3" />
                <stop offset="100%" style={{ stopColor: "var(--energy-1)" }} stopOpacity="0.3" />
              </linearGradient>
              <radialGradient id={`rm-dot-${flowId}`} cx="50%" cy="50%" r="50%">
                <stop offset="0%" stopColor="rgba(255,255,255,0.8)" />
                <stop offset="100%" stopColor="rgba(255,255,255,0)" />
              </radialGradient>
            </defs>
            <line x1="60" y1="150" x2="660" y2="150" stroke="var(--energy-0)" strokeWidth="2" opacity="0.35" />

            {PHASES.map((p) => (
              <g key={p.id} transform={`translate(${p.x} 150)`}>
                <circle r="14" fill="rgba(18,20,26,0.7)" stroke={p.color} strokeWidth="2" className="rm-dot" data-rm-track />
                <circle r="14" fill={`url(#rm-dot-${flowId})`} opacity="0.4" data-rm-track />
                <text y={46} textAnchor="middle" fill="rgba(255,255,255,0.6)" fontSize="10" letterSpacing="0.12em" fontFamily="inherit">{p.phase}</text>
                <text y={64} textAnchor="middle" fill="rgba(255,255,255,0.9)" fontSize="13" fontWeight="500" fontFamily="inherit">{p.title}</text>
              </g>
            ))}
          </svg>
        </div>

        <div className="roadmap-scene__cards">
          {PHASES.map((phase) => (
            <article key={phase.id} className="roadmap-card">
              <div className="roadmap-card__meta">
                <span className="roadmap-card__phase">{phase.phase}</span>
                <span className={`roadmap-card__status roadmap-card__status--${phase.statusTone}`}>
                  {phase.status}
                </span>
              </div>
              <h3 className="roadmap-card__title">{phase.title}</h3>
              <p className="roadmap-card__body">{phase.body}</p>
            </article>
          ))}
        </div>

        <div className="roadmap-scene__legend">
          <span className="roadmap-legend__item">
            <span className="roadmap-legend__dot" style={{ background: "var(--energy-0)" }} />
            In progress
          </span>
          <span className="roadmap-legend__item">
            <span className="roadmap-legend__dot" style={{ background: "var(--energy-2)" }} />
            Next
          </span>
          <span className="roadmap-legend__item">
            <span className="roadmap-legend__dot" style={{ background: "var(--energy-3)" }} />
            Planned
          </span>
        </div>
      </div>
    </section>
  );
}
