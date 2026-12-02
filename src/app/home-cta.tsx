"use client";

import { useRef, useEffect, useMemo, useId, useState } from "react";
import Link from "next/link";
import { Icon } from "@/components/ui/icon";

export function HomeCtaScene() {
  const seq = useRef<number | null>(null);
  const raf = useRef<number | null>(null);
  const reduced = useRef(false);
  const flowId = useId();
  const [revealed, setRevealed] = useState(0);

  useEffect(() => {
    reduced.current = window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches ?? false;
  }, []);

  useEffect(() => {
    if (reduced.current) {
      setRevealed(2);
      return;
    }
    const timer = window.setInterval(() => {
      setRevealed((value) => {
        if (value >= 2) {
          window.clearInterval(timer);
          return value;
        }
        return value + 1;
      });
    }, 900);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (reduced.current) return;
    seq.current = 0;
    function step() {
      seq.current = (seq.current ?? 0) + 1;
      if (seq.current !== null) {
        const t = (seq.current % 160) / 160;
        const v = 0.5 + 0.5 * Math.sin(t * Math.PI * 2);
        document.querySelectorAll<SVGElement>("[data-cta-network]").forEach((el, i) => {
          const delay = (i % 3) * 0.15;
          el.style.setProperty("--cta-pulse", String(0.5 + 0.5 * Math.sin((t + delay) * Math.PI * 2)));
        });
      }
      raf.current = requestAnimationFrame(step);
    }
    raf.current = requestAnimationFrame(step);
    return () => {
      if (raf.current !== null) cancelAnimationFrame(raf.current);
    };
  }, []);

  const edges = useMemo(() => {
    const positions = [
      { x: 200, y: 80 },
      { x: 540, y: 80 },
      { x: 80, y: 220 },
      { x: 660, y: 220 },
      { x: 360, y: 40 },
    ];
    return positions.map((p) => ({
      x1: 360,
      y1: 160,
      x2: p.x,
      y2: p.y,
      delay: (positions.indexOf(p) % 3) * 0.15,
    }));
  }, []);

  return (
    <section className="scene scene--cta" aria-labelledby="cta-title">
      <div className="scene__rail" data-cta-rail>
        <span className="scene__rail-tag">Scene 12</span>
        <span className="scene__rail-line" data-cta-rail-line />
      </div>

      <div className="cta-scene">
        <div className="cta-scene__head">
          <div className={`cta-scene__eyebrow ${revealed >= 1 ? "cta-scene__eyebrow--in" : ""}`} data-cta-reveal="1">
            <Icon name="rocket_launch" size={16} />
            Ready when you are
          </div>
          <h2 id="cta-title" className={`cta-scene__title ${revealed >= 1 ? "cta-scene__title--in" : ""}`} data-cta-reveal="1">
            One endpoint. Every model.
          </h2>
          <p className={`cta-scene__sub ${revealed >= 1 ? "cta-scene__sub--in" : ""}`} data-cta-reveal="1">
            Start on the playground, or sign in to the console and wire up your own
            routing policy.
          </p>
          <div className={`cta-scene__actions ${revealed >= 2 ? "cta-scene__actions--in" : ""}`} data-cta-reveal="2">
            <Link href="/dashboard/playground" className="btn btn--filled">
              <Icon name="play_arrow" size={16} />
              Open Playground
            </Link>
            <Link href="/control" className="btn btn--outlined">
              Sign in
            </Link>
          </div>
        </div>

        <div className="cta-scene__network" data-cta-network aria-hidden="true" style={{ opacity: revealed >= 2 ? 1 : 0, transition: "opacity 0.6s cubic-bezier(0.2,0,0,1)" }}>
          <svg viewBox="0 0 720 280" className="cta-scene__network-svg" preserveAspectRatio="xMidYMid meet">
            <defs>
              <radialGradient id={`cta-gw-${flowId}`} cx="50%" cy="55%" r="55%">
                <stop offset="0%" style={{ stopColor: "var(--energy-0)" }} stopOpacity="0.4" />
                <stop offset="60%" style={{ stopColor: "var(--energy-0)" }} stopOpacity="0.15" />
                <stop offset="100%" style={{ stopColor: "var(--energy-0)" }} stopOpacity="0" />
              </radialGradient>
              <linearGradient id={`cta-line-${flowId}`} x1="0" y1="0" x2="1" y2="0">
                <stop offset="0%" style={{ stopColor: "var(--energy-0)" }} stopOpacity="0.15" />
                <stop offset="50%" style={{ stopColor: "var(--energy-0)" }} stopOpacity="0.6" />
                <stop offset="100%" style={{ stopColor: "var(--energy-0)" }} stopOpacity="0.15" />
              </linearGradient>
            </defs>
            <rect x="0" y="0" width="720" height="280" fill="none" rx="16" />
            <circle cx="360" cy="160" r="120" fill={`url(#cta-gw-${flowId})`} />
            <circle cx="360" cy="160" r="46" fill="rgba(18,20,26,0.8)" stroke="var(--energy-0)" strokeWidth="1.5" />
            <circle cx="360" cy="160" r="20" fill="var(--energy-0)" opacity="0.9" />
            <circle cx="360" cy="160" r="46" fill="none" stroke="var(--energy-0)" strokeWidth="1" opacity="0.6" data-cta-pulse />

            {edges.map((e, i) => (
              <path
                key={i}
                d={`M ${e.x1} ${e.y1} L ${e.x2} ${e.y2}`}
                fill="none"
                stroke="var(--energy-0)"
                strokeWidth="1.5"
                strokeDasharray="4 6"
                opacity="0.55"
                data-cta-pulse
                style={{ transition: "opacity 0.4s" }}
              />
            ))}

            {[...Array(5)].map((_, i) => {
              const ang = (i / 5) * Math.PI * 2 - Math.PI / 2;
              const r = 90;
              return (
                <g key={i} transform={`translate(${360 + Math.cos(ang) * r} ${160 + Math.sin(ang) * r})`}>
                  <circle r="5" fill="var(--energy-0)" opacity="0.75" data-cta-pulse />
                  <text y="22" textAnchor="middle" fill="rgba(255,255,255,0.5)" fontSize="9" fontFamily="inherit">model</text>
                </g>
              );
            })}
          </svg>
        </div>
      </div>
    </section>
  );
}
