"use client";

import { useRef, useEffect, useMemo, useId, useState } from "react";

export function HomeSecurityScene() {
  const seq = useRef<number | null>(null);
  const raf = useRef<number | null>(null);
  const reduced = useRef(false);
  const flowId = useId();
  const [logging, setLogging] = useState(false);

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
        const v = 0.5 + 0.5 * Math.sin(t * Math.PI * 2);
        const lock = document.querySelector<HTMLElement>("[data-lock-glow]");
        if (lock) lock.style.setProperty("--lock-alpha", String(0.3 + 0.4 * v));
      }
      raf.current = requestAnimationFrame(step);
    }
    raf.current = requestAnimationFrame(step);
    return () => {
      if (raf.current !== null) cancelAnimationFrame(raf.current);
    };
  }, []);

  const steps = useMemo(
    () => [
      {
        key: "key-in",
        label: "Key enters the gateway",
        body: "Provider API keys are stored in the gateway. The console never renders them.",
        color: "var(--energy-0)",
        icon: "key",
      },
      {
        key: "key-store",
        label: "Stored securely",
        body: "Keys live in the gateway configuration, not in client code or environment dumps.",
        color: "var(--energy-1)",
        icon: "lock",
      },
      {
        key: "masked",
        label: "Masked in the console",
        body: "The console shows only a masked representation. The secret is returned once and never displayed again.",
        color: "var(--energy-2)",
        icon: "visibility_off",
      },
      {
        key: "prompt",
        label: "Prompt logging is explicit",
        body: "Prompts are logged only when you turn prompt logging on. It is not the default.",
        color: "var(--energy-3)",
        icon: "admin_panel_settings",
      },
    ],
    [],
  );

  return (
    <section className="scene scene--security" aria-labelledby="security-title">
      <div className="scene__rail" data-security-rail>
        <span className="scene__rail-tag">Scene 07</span>
        <span className="scene__rail-line" data-security-rail-line />
      </div>

      <div className="security-scene">
        <div className="scene__eyebrow">Security and privacy</div>
        <h2 id="security-title" className="security-scene__title">
          Your keys stay yours.
        </h2>
        <p className="security-scene__sub">
          Provider keys never leave the gateway. The console never renders them, and prompts
          are logged only when you turn that on.
        </p>

        <div className="security-scene__stage">
          <div className="security-viz">
            <svg viewBox="0 0 480 220" className="security-viz__svg" preserveAspectRatio="xMidYMid meet" aria-hidden="true">
              <defs>
                <linearGradient id={`sec-bg-${flowId}`} x1="0" y1="0" x2="1" y2="0">
                  <stop offset="0%" stopColor="rgba(255,255,255,0.03)" />
                  <stop offset="100%" stopColor="rgba(255,255,255,0.08)" />
                </linearGradient>
                <linearGradient id={`sec-path-${flowId}`} x1="0" y1="0" x2="1" y2="0">
                  <stop offset="0%" style={{ stopColor: "var(--energy-0)" }} stopOpacity="0.15" />
                  <stop offset="50%" style={{ stopColor: "var(--energy-0)" }} stopOpacity="0.5" />
                  <stop offset="100%" style={{ stopColor: "var(--energy-0)" }} stopOpacity="0.15" />
                </linearGradient>
              </defs>
              <rect x="0" y="0" width="480" height="220" fill={`url(#sec-bg-${flowId})`} rx="16" />

              <g transform="translate(40 60)">
                <rect x="0" y="0" width="120" height="100" rx="10" fill="rgba(18,20,26,0.6)" stroke="rgba(255,255,255,0.1)" strokeWidth="1" />
                <text x="60" y="28" textAnchor="middle" fill="rgba(255,255,255,0.6)" fontSize="10" letterSpacing="0.1em" fontFamily="inherit">PROVIDER KEY</text>
                <rect x="14" y="40" width="92" height="20" rx="6" fill="rgba(255,255,255,0.04)" />
                <text x="60" y="55" textAnchor="middle" fill="rgba(255,255,255,0.7)" fontSize="10" fontFamily="ui-monospace, monospace">sk-••••••••••</text>
                <circle cx="60" cy="82" r="6" fill="var(--energy-0)" opacity="0.85" />
              </g>

              <path
                d="M 180 110 L 240 110"
                stroke="var(--energy-0)"
                strokeWidth="2"
                strokeLinecap="round"
                opacity="0.5"
              />
              <circle r="3" fill="var(--energy-0)" opacity="0.9">
                <animateMotion dur="2.5s" repeatCount="indefinite" path="M 180 110 L 240 110" />
              </circle>

              <g transform="translate(240 10)">
                <rect x="0" y="0" width="200" height="200" rx="16" fill="rgba(18,20,26,0.7)" stroke="rgba(255,255,255,0.1)" strokeWidth="1" />
                <text x="100" y="32" textAnchor="middle" fill="rgba(255,255,255,0.6)" fontSize="10" letterSpacing="0.1em" fontFamily="inherit">GATEWAY</text>
                <circle cx="100" cy="70" r="30" fill="rgba(18,20,26,0.6)" stroke="var(--energy-0)" strokeWidth="1.5" />
                <circle cx="100" cy="70" r="10" fill="var(--energy-0)" opacity="0.9" />
                <g transform="translate(100 70)">
                  <path d="M -8 -8 L 0 -8 L 0 -18 M 0 -8 L 8 -8" stroke="rgba(255,255,255,0.9)" strokeWidth="2" fill="none" strokeLinecap="round" strokeLinejoin="round" />
                  <path d="M 0 2 L -4 2 L -4 6 L -2 8 L 0 6 L 2 8 L 4 6 L 4 2 Z" fill="rgba(255,255,255,0.95)" />
                </g>
                <text x="100" y="120" textAnchor="middle" fill="rgba(255,255,255,0.55)" fontSize="9.5" fontFamily="inherit">Keys stored here</text>
                <text x="100" y="134" textAnchor="middle" fill="rgba(255,255,255,0.4)" fontSize="9" fontFamily="inherit">Never rendered</text>
              </g>

              <path
                d="M 460 110 L 400 110"
                stroke="var(--energy-0)"
                strokeWidth="2"
                strokeLinecap="round"
                opacity="0.5"
                transform="rotate(180 430 110)"
              />
              <circle r="3" fill="var(--energy-0)" opacity="0.9">
                <animateMotion dur="2.5s" begin="0.7s" repeatCount="indefinite" path="M 460 110 L 400 110" />
              </circle>

              <g transform="translate(320 140)">
                <rect x="0" y="0" width="150" height="70" rx="10" fill="rgba(18,20,26,0.6)" stroke="rgba(255,255,255,0.1)" strokeWidth="1" />
                <text x="75" y="22" textAnchor="middle" fill="rgba(255,255,255,0.6)" fontSize="10" letterSpacing="0.1em" fontFamily="inherit">CONSOLE</text>
                <rect x="12" y="32" width="126" height="20" rx="6" fill="rgba(255,255,255,0.04)" />
                <text x="75" y="47" textAnchor="middle" fill="rgba(255,255,255,0.7)" fontSize="10" fontFamily="ui-monospace, monospace">sk-••••••••••</text>
                <text x="75" y="62" textAnchor="middle" fill="rgba(255,255,255,0.4)" fontSize="8.5" fontFamily="inherit">secret hidden</text>
              </g>
            </svg>

            <div className="security-viz__lock" data-lock-glow style={{ "--lock-alpha": "0.3" } as React.CSSProperties} aria-hidden="true">
              <svg viewBox="0 0 48 48" className="security-viz__lock-icon" aria-hidden="true">
                <rect x="10" y="20" width="28" height="20" rx="3" fill="none" stroke="var(--energy-0)" strokeWidth="2" />
                <path d="M 16 20 L 16 13 A 8 8 0 0 1 32 13 L 32 20" fill="none" stroke="var(--energy-0)" strokeWidth="2" />
                <circle cx="24" cy="30" r="2.5" fill="var(--energy-0)" />
              </svg>
            </div>
          </div>

          <div className="security-scene__flow">
            {steps.map((step, idx) => (
              <div key={step.key} className={`security-step ${idx < 3 ? "security-step--entered" : ""}`} style={{ transitionDelay: `${idx * 0.1}s` }}>
                <span className="security-step__dot" style={{ background: step.color }} />
                <div className="security-step__body">
                  <h3 className="security-step__title">{step.label}</h3>
                  <p className="security-step__text">{step.body}</p>
                </div>
              </div>
            ))}
          </div>
        </div>        <div className="security-scene__opt">
          <span className="security-opt__label" id="security-prompt-logging-label">Prompt logging</span>
          <button
            type="button"
            className={`security-toggl ${logging ? "security-toggl--on" : ""}`}
            onClick={() => setLogging((v) => !v)}
            aria-pressed={logging}
            aria-labelledby="security-prompt-logging-label"
          >
            <span className="security-toggl__knob" />
          </button>
          <span className="security-opt__state">{logging ? "On" : "Off"}</span>
          <p className="security-opt__note">Prompts are logged only when this is on.</p>
        </div>
      </div>
    </section>
  );
}

