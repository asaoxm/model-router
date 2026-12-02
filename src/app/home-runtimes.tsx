"use client";

import { useRef, useEffect, useId, useState } from "react";

const LOCAL_FEATURES = [
  { label: "Node.js", sub: "Same codebase, local runtime", icon: "N" },
  { label: "SQLite", sub: "Catalog and request log on disk" },
  { label: "Local ModelRouter", sub: "Develop on your machine" },
];

const EDGE_FEATURES = [
  { label: "Cloudflare Worker", sub: "Same codebase, edge runtime", icon: "C" },
  { label: "Edge infrastructure", sub: "Deploy when you are ready" },
  { label: "Same routing interface", sub: "Identical Router seam" },
];

export function HomeRuntimesScene() {
  const [view, setView] = useState<"node" | "cloudflare">("node");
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
        const t = (seq.current % 240) / 240;
        const pulse = 0.5 + 0.5 * Math.sin(t * Math.PI * 2);
        document.querySelectorAll<HTMLElement>("[data-runtime-glow]").forEach((el, i) => {
          const delay = (i % 2) * 0.5;
          const v = 0.5 + 0.5 * Math.sin((t + delay) * Math.PI * 2);
          el.style.setProperty("--glow-alpha", String(0.15 + 0.25 * v));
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
    <section className="scene scene--runtimes" aria-labelledby="runtimes-title">
      <div className="scene__rail" data-runtimes-rail>
        <span className="scene__rail-tag">Scene 05</span>
        <span className="scene__rail-line" data-runtimes-rail-line />
      </div>

      <div className="runtimes-scene">
        <div className="scene__eyebrow">Two runtimes</div>
        <h2 id="runtimes-title" className="runtimes-scene__title">
          Develop locally. Ship to the edge.
        </h2>
        <p className="runtimes-scene__sub">
          The same codebase runs fully locally in Node with SQLite, and as a Cloudflare
          Worker. Develop on your machine, ship to the edge.
        </p>

        <div className="runtimes-scene__split">
          <button
            type="button"
            className={`runtime-env ${view === "node" ? "runtime-env--active" : ""}`}
            data-runtime-glow
            data-local-glow
            aria-pressed={view === "node"}
            onClick={() => setView("node")}
            style={{ "--glow-color": "var(--energy-0)" } as React.CSSProperties}
          >
            <span className="runtime-env__label">Local runtime</span>
            <span className="runtime-env__grid">
              {LOCAL_FEATURES.map((f) => (
                <span key={f.label} className="runtime-feature">
                  <span className="runtime-feature__dot" style={{ background: f.label === "Node.js" ? "var(--energy-0)" : f.label === "SQLite" ? "var(--energy-2)" : "var(--energy-3)" }} aria-hidden="true" />
                  <span className="runtime-feature__body">
                    <span className="runtime-feature__label">{f.label}</span>
                    <span className="runtime-feature__sub">{f.sub}</span>
                  </span>
                </span>
              ))}
            </span>
            <svg viewBox="0 0 320 120" className="runtime-env__svg" preserveAspectRatio="xMidYMid meet" aria-hidden="true">
              <defs>
                <linearGradient id={`rl-${flowId}`} x1="0" y1="0" x2="1" y2="0">
                  <stop offset="0%" style={{ stopColor: "var(--energy-0)" }} stopOpacity="0.25" />
                  <stop offset="100%" style={{ stopColor: "var(--energy-0)" }} stopOpacity="0" />
                </linearGradient>
              </defs>
              <rect x="0" y="0" width="320" height="120" fill="rgba(18,20,26,0.5)" rx="12" />
              <g transform="translate(80 60)">
                <rect x="-18" y="-18" width="36" height="36" rx="6" fill="rgba(18,20,26,0.7)" stroke="var(--energy-0)" strokeWidth="1.5" />
                <text x="0" y="6" textAnchor="middle" fill="rgba(255,255,255,0.9)" fontSize="18" fontWeight="600" fontFamily="inherit">N</text>
              </g>
              <text x="240" y="100" textAnchor="middle" fill="rgba(255,255,255,0.6)" fontSize="10" fontFamily="inherit">Local instance</text>
              <path d="M 98 58 L 222 58" stroke="var(--energy-0)" strokeWidth="1.5" strokeDasharray="4 5" opacity="0.5" />
              <circle r="3" fill="var(--energy-0)" opacity="0.9">
                <animateMotion dur="3s" repeatCount="indefinite" path="M 98 58 L 222 58" />
              </circle>
            </svg>
          </button>

          <button
            type="button"
            className={`runtime-env runtime-env--edge ${view === "cloudflare" ? "runtime-env--active" : ""}`}
            data-runtime-glow
            data-edge-glow
            aria-pressed={view === "cloudflare"}
            onClick={() => setView("cloudflare")}
            style={{ "--glow-color": "var(--energy-4)" } as React.CSSProperties}
          >
            <span className="runtime-env__label">Edge runtime</span>
            <span className="runtime-env__grid">
              {EDGE_FEATURES.map((f) => (
                <span key={f.label} className="runtime-feature">
                  <span className="runtime-feature__dot" style={{ background: f.label === "Cloudflare Worker" ? "var(--energy-4)" : f.label === "Edge infrastructure" ? "var(--energy-2)" : "var(--energy-0)" }} aria-hidden="true" />
                  <span className="runtime-feature__body">
                    <span className="runtime-feature__label">{f.label}</span>
                    <span className="runtime-feature__sub">{f.sub}</span>
                  </span>
                </span>
              ))}
            </span>            <svg viewBox="0 0 320 120" className="runtime-env__svg" preserveAspectRatio="xMidYMid meet" aria-hidden="true">
              <defs>
                <linearGradient id={`re-${flowId}`} x1="0" y1="0" x2="1" y2="0">
                  <stop offset="0%" style={{ stopColor: "var(--energy-4)" }} stopOpacity="0.25" />
                  <stop offset="100%" style={{ stopColor: "var(--energy-4)" }} stopOpacity="0" />
                </linearGradient>
              </defs>
              <rect x="0" y="0" width="320" height="120" fill="rgba(18,20,26,0.5)" rx="12" />
              <g transform="translate(80 60)">
                <rect x="-18" y="-18" width="36" height="36" rx="6" fill="rgba(18,20,26,0.7)" stroke="var(--energy-4)" strokeWidth="1.5" />
                <text x="0" y="6" textAnchor="middle" fill="rgba(255,255,255,0.9)" fontSize="18" fontWeight="600" fontFamily="inherit">C</text>
              </g>
              <text x="240" y="100" textAnchor="middle" fill="rgba(255,255,255,0.6)" fontSize="10" fontFamily="inherit">Edge instance</text>
              <path d="M 98 58 L 222 58" stroke="var(--energy-4)" strokeWidth="1.5" strokeDasharray="4 5" opacity="0.5" />
              <circle r="3" fill="var(--energy-4)" opacity="0.9">
                <animateMotion dur="3s" begin="0.6s" repeatCount="indefinite" path="M 98 58 L 222 58" />
              </circle>
            </svg>
          </button>
        </div>

        <div className="runtimes-scene__bridge">
          <div className="runtimes-bridge">
            <span className="runtimes-bridge__label">Same codebase, two runtimes</span>
            <div className="runtimes-bridge__line" data-runtimes-line />
          </div>
        </div>
      </div>
    </section>
  );
}
