"use client";

import Link from "next/link";
import { useId, useRef, useEffect, useState } from "react";
import { Icon } from "@/components/ui/icon";
import { FLAGSHIP_MODELS, FLAGSHIP_NAMES } from "./home-flagship";
import { ModelMark, logoForMaker } from "./home-model-logos";

type EndpointType = "balanced" | "fast" | "cheap" | "capable";

const ENDPOINTS: Array<{ id: EndpointType; label: string; hue: string; note: string }> = [
  { id: "balanced", label: "router/balanced", hue: "var(--energy-0)", note: "Best fit, all things considered" },
  { id: "fast", label: "router/fast", hue: "var(--energy-2)", note: "Lowest expected latency first" },
  { id: "cheap", label: "router/cheap", hue: "var(--energy-3)", note: "Cheapest viable candidate wins" },
  { id: "capable", label: "router/capable", hue: "var(--energy-1)", note: "Capability tuned for the task" },
];

export function HomeHero() {
  const seq = useRef<number | null>(null);
  const raf = useRef<number | null>(null);
  const reduced = useRef(false);
  const burstRef = useRef<number | null>(null);
  const [active, setActive] = useState<EndpointType>("balanced");
  const traceId = useId();
  const burstId = useId();
  const endpointsUrl = "https://router.example/chat/completions";

  useEffect(() => {
    reduced.current =
      window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches ?? false;
  }, []);

  useEffect(() => {
    if (reduced.current) return;
    seq.current = 0;
    function step() {
      seq.current = (seq.current ?? 0) + 1;
      if (seq.current !== null) {
        const scene = (seq.current % 80) / 80;
        const r1 = 0.5 + 0.5 * Math.sin(scene * Math.PI * 2 + 0.6);
        const r2 = 0.5 + 0.5 * Math.sin(scene * Math.PI * 2 + 3.5);
        const r3 = 0.5 + 0.5 * Math.sin(scene * Math.PI * 2 + 6.2);
        const g1 = document.querySelector<SVGElement>('[data-glow-1]');
        const g2 = document.querySelector<SVGElement>('[data-glow-2]');
        const g3 = document.querySelector<SVGElement>('[data-glow-3]');
        if (g1) g1.style.opacity = String(0.18 + 0.28 * r1);
        if (g2) g2.style.opacity = String(0.10 + 0.18 * r2);
        if (g3) g3.style.opacity = String(0.08 + 0.16 * r3);
      }
      raf.current = requestAnimationFrame(step);
    }
    raf.current = requestAnimationFrame(step);
    return () => {
      if (raf.current !== null) cancelAnimationFrame(raf.current);
    };
  }, []);

  useEffect(() => {
    const el = document.querySelector<SVGElement>('[data-burst-2]');
    if (!el || reduced.current) return;
    clearTimeout(burstRef.current as unknown as number);
    burstRef.current = window.setTimeout(() => {
      el.style.animation = "none";
      el.getBoundingClientRect();
      el.style.animation =
        `${0.75}s cubic-bezier(0.2, 0, 0, 1) ${burstId} burst-in both`;
    }, 150);
    return () => clearTimeout(burstRef.current as unknown as number);
  }, [active, burstId]);

  return (
    <section className="hero" aria-labelledby="hero-title" data-hero-scene data-backdrop="0">
      <div className="hero__bg" aria-hidden="true">
        <div className="hero__aurora" />
        <div className="hero__grid" data-grid />
        <div className="hero__orb hero__orb--1" data-glow-1 style={{ "--orb-hue": "var(--energy-0)" } as React.CSSProperties} />
        <div className="hero__orb hero__orb--2" data-glow-2 style={{ "--orb-hue": "var(--energy-1)" } as React.CSSProperties} />
        <div className="hero__orb hero__orb--3" data-glow-3 style={{ "--orb-hue": "var(--energy-3)" } as React.CSSProperties} />
        <div className="hero__scan" aria-hidden="true">
          <span className="hero__scan-line" data-scan-line />
          <span className="hero__scan-dot" data-scan-dot />
        </div>
      </div>

      <div className="hero__eyebrow" data-hero-reveal="0" data-lag data-delay="0s">
        <Icon name="router" size={14} />
        Adaptive ModelPilot
      </div>

      <h1 id="hero-title" className="hero__title" data-hero-reveal="1" data-lag data-delay="0.08s">
        One endpoint.
        <br />
        <em>Every model.</em>
        <br />
        A decision you can read.
      </h1>

      <p className="hero__lede" data-hero-reveal="2" data-lag data-delay="0.16s">
        Adaptive ModelPilot is an OpenAI-compatible gateway with a deterministic router.
        ChatGPT Astra and Sol, Claude Opus, Sonnet and Haiku, Gemini 4 Argon,
        DeepSeek V4.1 — change your base URL, keep your client, and see exactly
        why each request went where it did.
      </p>

      <div className="hero__actions" data-hero-reveal="3" data-lag data-delay="0.24s">
        <Link href="/dashboard/playground" className="btn btn--filled">
          <Icon name="play_arrow" size={16} />
          Open Playground
        </Link>
        <Link href="/control" className="btn btn--outlined">
          Sign in
        </Link>
      </div>

      <div className="hero__schema" data-hero-reveal="4" data-lag data-delay="0.32s" aria-label="Supported capabilities">
        <span className="badge">OpenAI-compatible</span>
        <span className="badge">Deterministic routing</span>
        <span className="badge">Explainable traces</span>
        <span className="badge">Local + Workers</span>
      </div>

      <div className="hero__stage">
        <div className="router-svg">
          <svg
            viewBox="0 0 920 560"
            className="router-svg__stage"
            preserveAspectRatio="xMidYMid meet"
            role="img"
            aria-label="Adaptive ModelPilot routing diagram"
          >
            <defs>
              <radialGradient id={`g-gw-${traceId}`} cx="50%" cy="42%" r="65%">
                <stop offset="0%" stopColor="rgba(79,125,255,0.55)" />
                <stop offset="45%" stopColor="rgba(79,125,255,0.18)" />
                <stop offset="100%" stopColor="rgba(79,125,255,0)" />
              </radialGradient>
              <radialGradient id={`g-node-${traceId}`} cx="50%" cy="50%" r="50%">
                <stop offset="0%" stopColor="rgba(255,255,255,0.45)" />
                <stop offset="100%" stopColor="rgba(255,255,255,0)" />
              </radialGradient>
              <linearGradient id={`g-trace-${traceId}`} x1="0" y1="0" x2="1" y2="0">
                <stop offset="0%" style={{ stopColor: "var(--energy-0)" }} stopOpacity="0.12" />
                <stop offset="50%" style={{ stopColor: "var(--energy-0)" }} stopOpacity="0.28" />
                <stop offset="100%" style={{ stopColor: "var(--energy-0)" }} stopOpacity="0.12" />
              </linearGradient>
              <linearGradient id={`g-rail-${traceId}`} x1="0" y1="0" x2="1" y2="0">
                <stop offset="0%" stopColor="rgba(255,255,255,0.06)" />
                <stop offset="100%" stopColor="rgba(255,255,255,0.12)" />
              </linearGradient>
              <pattern id={`p-grid-${traceId}`} width="32" height="32" patternUnits="userSpaceOnUse">
                <path d="M 32 0 L 0 0 0 32" fill="none" stroke="rgba(255,255,255,0.04)" strokeWidth="1" />
              </pattern>
              <filter id={`f-glow-${traceId}`} x="-50%" y="-50%" width="200%" height="200%">
                <feGaussianBlur stdDeviation="4" />
                <feComposite in2="SourceGraphic" operator="over" />
              </filter>
            </defs>

            <rect x="0" y="0" width="920" height="560" fill={`url(#p-grid-${traceId})`} />

            <g className="router-svg__gateway">
              <circle cx="460" cy="280" r="170" fill={`url(#g-gw-${traceId})`} />
              <circle cx="460" cy="280" r="132" stroke="rgba(255,255,255,0.10)" strokeWidth="1" fill="none" />
              <circle cx="460" cy="280" r="98" stroke="rgba(255,255,255,0.08)" strokeWidth="1" fill="none" />

              <circle cx="460" cy="280" r="46" fill="rgba(18,20,26,0.85)" stroke="var(--energy-0)" strokeWidth="1.5" />
              <circle cx="460" cy="280" r="18" fill="var(--energy-0)" filter={`url(#f-glow-${traceId})`} />
              <circle cx="460" cy="280" r="46" fill="none" stroke="var(--energy-0)" strokeWidth="1" opacity="0.5">
                <animate
                  attributeName="r"
                  values="46;56;46"
                  dur="4s"
                  repeatCount="indefinite"
                  calcMode="spline"
                  keyTimes="0;0.5;1"
                  keySplines="0.42 0 0.58 1; 0.42 0 0.58 1"
                />
                <animate
                  attributeName="opacity"
                  values="0.5;0;0.5"
                  dur="4s"
                  repeatCount="indefinite"
                  calcMode="spline"
                  keyTimes="0;0.5;1"
                  keySplines="0.42 0 0.58 1; 0.42 0 0.58 1"
                />
              </circle>

              <g className="router-svg__mark" transform="translate(460 280)">
                <path d="M -11 -11 L 0 -11 L 0 -22 M 0 -11 L 11 -11" stroke="rgba(255,255,255,0.9)" strokeWidth="2" fill="none" strokeLinecap="round" strokeLinejoin="round" />
                <path d="M 0 2 L -5 2 L -5 7 L -2 10 L 0 7 L 2 10 L 5 7 L 5 2 Z" fill="rgba(255,255,255,0.95)" />
                <path d="M 11 -2 L 11 7 L 16 7" stroke="rgba(255,255,255,0.9)" strokeWidth="2" fill="none" strokeLinecap="round" strokeLinejoin="round" />
              </g>
            </g>

            <g className="router-svg__nodes" data-nodes>
              <g transform="translate(130 120)" data-orbit="0" data-node data-orb="node-a">
                <circle r="26" fill="rgba(18,20,26,0.7)" stroke="var(--energy-2)" strokeWidth="1.25" />
                <circle r="26" fill={`url(#g-node-${traceId})`} opacity="0.35" />
                <text x="0" y="4" textAnchor="middle" fill="rgba(255,255,255,0.95)" fontSize="11" fontWeight="500" fontFamily="inherit">Astra</text>
                <text x="0" y="20" textAnchor="middle" fill="rgba(255,255,255,0.55)" fontSize="9" fontFamily="inherit">OpenAI</text>
                <circle cx="18" cy="-18" r="4.5" fill="var(--energy-2)" stroke="rgba(18,20,26,0.9)" strokeWidth="1.5" opacity="0.95" />
              </g>

              <g transform="translate(790 120)" data-orbit="1" data-node data-orb="node-b">
                <circle r="26" fill="rgba(18,20,26,0.7)" stroke="var(--energy-4)" strokeWidth="1.25" />
                <circle r="26" fill={`url(#g-node-${traceId})`} opacity="0.35" />
                <text x="0" y="4" textAnchor="middle" fill="rgba(255,255,255,0.95)" fontSize="11" fontWeight="500" fontFamily="inherit">Opus</text>
                <text x="0" y="20" textAnchor="middle" fill="rgba(255,255,255,0.55)" fontSize="9" fontFamily="inherit">Anthropic</text>
                <circle cx="18" cy="-18" r="4.5" fill="var(--energy-4)" stroke="rgba(18,20,26,0.9)" strokeWidth="1.5" opacity="0.95" />
              </g>

              <g transform="translate(80 372)" data-orbit="2" data-node data-orb="node-c">
                <circle r="26" fill="rgba(18,20,26,0.7)" stroke="var(--energy-3)" strokeWidth="1.25" />
                <circle r="26" fill={`url(#g-node-${traceId})`} opacity="0.35" />
                <text x="0" y="4" textAnchor="middle" fill="rgba(255,255,255,0.95)" fontSize="11" fontWeight="500" fontFamily="inherit">Haiku</text>
                <text x="0" y="20" textAnchor="middle" fill="rgba(255,255,255,0.55)" fontSize="9" fontFamily="inherit">Anthropic</text>
                <circle cx="18" cy="-18" r="4.5" fill="var(--energy-3)" stroke="rgba(18,20,26,0.9)" strokeWidth="1.5" opacity="0.95" />
              </g>

              <g transform="translate(840 372)" data-orbit="3" data-node data-orb="node-d">
                <circle r="26" fill="rgba(18,20,26,0.7)" stroke="var(--energy-1)" strokeWidth="1.25" />
                <circle r="26" fill={`url(#g-node-${traceId})`} opacity="0.35" />
                <text x="0" y="4" textAnchor="middle" fill="rgba(255,255,255,0.95)" fontSize="11" fontWeight="500" fontFamily="inherit">Argon</text>
                <text x="0" y="20" textAnchor="middle" fill="rgba(255,255,255,0.55)" fontSize="9" fontFamily="inherit">Google</text>
                <circle cx="18" cy="-18" r="4.5" fill="var(--energy-1)" stroke="rgba(18,20,26,0.9)" strokeWidth="1.5" opacity="0.95" />
              </g>
            </g>

            <g className="router-svg__paths" data-paths>
              <path
                d="M 130 120 Q 300 80 460 280"
                fill="none"
                stroke="rgba(255,255,255,0.12)"
                strokeWidth="1.25"
                strokeDasharray="4 8"
                data-path
              />
              <path
                d="M 790 120 Q 600 80 460 280"
                fill="none"
                stroke="rgba(255,255,255,0.12)"
                strokeWidth="1.25"
                strokeDasharray="4 8"
                data-path
              />
              <path
                d="M 80 372 Q 220 440 460 280"
                fill="none"
                stroke="rgba(255,255,255,0.12)"
                strokeWidth="1.25"
                strokeDasharray="4 8"
                data-path
              />
              <path
                d="M 840 372 Q 680 440 460 280"
                fill="none"
                stroke="rgba(255,255,255,0.12)"
                strokeWidth="1.25"
                strokeDasharray="4 8"
                data-path
              />

              <g data-packets>
                <circle r="3" fill="var(--energy-0)" filter={`url(#f-glow-${traceId})`} data-packet data-packet-index="0">
                  <animateMotion dur="7s" repeatCount="indefinite" begin="0.8s" path="M 130 120 Q 300 80 460 280" />
                  <animate attributeName="opacity" values="0;1;1;0" keyTimes="0;0.1;0.8;1" dur="7s" begin="0.8s" repeatCount="indefinite" />
                </circle>
                <circle r="3" fill="var(--energy-0)" filter={`url(#f-glow-${traceId})`} data-packet data-packet-index="1">
                  <animateMotion dur="7s" repeatCount="indefinite" begin="2.6s" path="M 840 372 Q 680 440 460 280" />
                  <animate attributeName="opacity" values="0;1;1;0" keyTimes="0;0.1;0.8;1" dur="7s" begin="2.6s" repeatCount="indefinite" />
                </circle>
                <circle r="2.4" fill="var(--energy-1)" data-packet data-packet-index="2">
                  <animateMotion dur="7s" repeatCount="indefinite" begin="4.3s" path="M 790 120 Q 600 80 460 280" />
                  <animate attributeName="opacity" values="0;1;1;0" keyTimes="0;0.1;0.8;1" dur="7s" begin="4.3s" repeatCount="indefinite" />
                </circle>
                <circle r="2.4" fill="var(--energy-3)" data-packet data-packet-index="3">
                  <animateMotion dur="7s" repeatCount="indefinite" begin="6.1s" path="M 80 372 Q 220 440 460 280" />
                  <animate attributeName="opacity" values="0;1;1;0" keyTimes="0;0.1;0.8;1" dur="7s" begin="6.1s" repeatCount="indefinite" />
                </circle>
              </g>
            </g>

            <g className="router-svg__trace" data-trace data-trace-panel>
              <g opacity="0" className="router-svg__trace-panel pre" style={{ transition: "opacity 0.5s cubic-bezier(0.2,0,0,1)" }}>
                <rect x="612" y="40" width="292" height="200" rx="14" fill="rgba(18,20,26,0.6)" stroke="rgba(255,255,255,0.10)" strokeWidth="1" />
                <rect x="612" y="40" width="292" height="6" fill="var(--energy-0)" opacity="0.28" />
                <text x="628" y="72" fill="rgba(255,255,255,0.85)" fontSize="11" fontWeight="600" fontFamily="inherit" letterSpacing="0.08em">REQUEST IN</text>
                <text x="628" y="90" fill="rgba(255,255,255,0.55)" fontSize="11" fontFamily="inherit">curl ${endpointsUrl}</text>
                <text x="628" y="106" fill="rgba(255,255,255,0.4)" fontSize="10.5" fontFamily="inherit">model: router/balanced</text>
                <text x="628" y="140" fill="rgba(255,255,255,0.85)" fontSize="11" fontWeight="600" fontFamily="inherit" letterSpacing="0.08em">CANDIDATES</text>
                <text x="628" y="158" fill="rgba(255,255,255,0.55)" fontSize="11" fontFamily="inherit">Astra · Opus · Haiku · Argon</text>
                <text x="628" y="178" fill="rgba(255,255,255,0.55)" fontSize="11" fontFamily="inherit">scored on cost, latency, capability</text>
              </g>

              <g opacity="0" className="router-svg__trace-panel mid" style={{ transition: "opacity 0.5s cubic-bezier(0.2,0,0,1)", transform: "translateY(0px)" }}>
                <rect x="612" y="40" width="292" height="200" rx="14" fill="rgba(18,20,26,0.6)" stroke="rgba(255,255,255,0.10)" strokeWidth="1" />
                <rect x="612" y="40" width="292" height="6" fill="var(--energy-0)" opacity="0.28" />
                <text x="628" y="72" fill="rgba(255,255,255,0.85)" fontSize="11" fontWeight="600" fontFamily="inherit" letterSpacing="0.08em">ROUTE CHOSEN</text>
                <text x="628" y="90" fill="rgba(255,255,255,0.55)" fontSize="11" fontFamily="inherit">router/balanced → Claude Opus</text>
                <text x="628" y="112" fill="rgba(255,255,255,0.5)" fontSize="10.5" fontFamily="inherit">winner: Opus (best all-round fit)</text>
                <text x="628" y="138" fill="rgba(255,255,255,0.85)" fontSize="11" fontWeight="600" fontFamily="inherit" letterSpacing="0.08em">FALLBACK</text>
                <text x="628" y="156" fill="rgba(255,255,255,0.55)" fontSize="11" fontFamily="inherit">next best: ChatGPT Astra</text>
              </g>

              <g visibility="hidden" className="router-svg__trace-panel post" style={{ transition: "opacity 0.5s cubic-bezier(0.2,0,0,1)" }}>
                <rect x="612" y="40" width="292" height="200" rx="14" fill="rgba(18,20,26,0.6)" stroke="rgba(255,255,255,0.10)" strokeWidth="1" />
                <rect x="612" y="40" width="292" height="6" fill="var(--energy-0)" opacity="0.28" />
                <text x="628" y="72" fill="rgba(255,255,255,0.85)" fontSize="11" fontWeight="600" fontFamily="inherit" letterSpacing="0.08em">WHY THIS MODEL</text>
                <text x="628" y="92" fill="rgba(255,255,255,0.55)" fontSize="11" fontFamily="inherit">Best capability fit under the cost cap.</text>
                <text x="628" y="108" fill="rgba(255,255,255,0.5)" fontSize="10.5" fontFamily="inherit">Latency inside the target band.</text>
                <text x="628" y="128" fill="rgba(255,255,255,0.55)" fontSize="11" fontFamily="inherit">Alternatives scored lower.</text>
              </g>

              <text x="758" y="262" textAnchor="middle" fill="rgba(255,255,255,0.35)" fontSize="9.5" fontFamily="inherit" letterSpacing="0.08em">TRACE</text>
            </g>
          </svg>

          <div className="router-svg__endpoints" role="group" aria-label="Routing endpoints">
            {ENDPOINTS.map((ep) => (
              <button
                key={ep.id}
                type="button"
                className={`router-svg__endpoint ${active === ep.id ? "router-svg__endpoint--active" : ""}`}
                onClick={() => setActive(ep.id)}
                aria-pressed={active === ep.id}
              >
                <span className="router-svg__endpoint-dot" style={{ background: ep.hue }} />
                <span className="router-svg__endpoint-label">{ep.label}</span>
                <span className="router-svg__endpoint-note">{ep.note}</span>
              </button>
            ))}
          </div>
        </div>

        <div className="router-svg__burst" data-burst data-burst-2 style={{ "--burst-color": "var(--energy-0)" } as React.CSSProperties} aria-hidden="true">
          {[...Array(18)].map((_, i) => {
            const ang = (i / 18) * Math.PI * 2;
            return (
              <span
                key={i}
                className="router-svg__burst-ray"
                style={{
                  transform: `translate(-50%, -50%) rotate(${ang}rad) translate(30px)`,
                  background: `var(--burst-color)`,
                }}
              />
            );
          })}
        </div>
      </div>

      <p className="sr-only">
        Flagship models routed today: {FLAGSHIP_NAMES.join(", ")}.
      </p>

      <div className="hero__marquee" aria-hidden="true">
        <div className="hero__marquee-track">
          {[...FLAGSHIP_MODELS, ...FLAGSHIP_MODELS].map((model, index) => {
            const logo = logoForMaker(model.family);
            return (
              <span className="hero__marquee-item" key={`${model.name}-${index}`}>
                {logo ? (
                  <span className="hero__marquee-mark">
                    <ModelMark logo={logo} />
                  </span>
                ) : (
                  <span className="hero__marquee-dot" />
                )}
                {model.name}
              </span>
            );
          })}
        </div>
      </div>

      <div className="hero__scroll" data-hero-reveal="5" data-lag data-delay="0.42s" aria-hidden="true">
        <span>Scroll</span>
        <span className="hero__scroll-dot" />
      </div>
    </section>
  );
}
