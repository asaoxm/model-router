"use client";

import { useRef, useEffect, useId } from "react";

type StepId = "point" | "pick" | "read";

const STEPS: Array<{
  id: StepId;
  number: string;
  head: string;
  title: string;
  body: string;
  code: string;
  lang: string;
  accent: string;
}> = [
  {
    id: "point",
    number: "01",
    head: "Point your client",
    title: "Set the base URL",
    body: "Replace `api.openai.com` with your Adaptive ModelPilot endpoint. Your existing OpenAI SDK keeps working.",
    lang: "diff",
    code: `from openai import OpenAI

client = OpenAI(
-    base_url="https://api.openai.com/v1",
+    base_url="https://router.example/v1",
     api_key=os.environ["MODELROUTER_KEY"],
)`,
    accent: "var(--energy-0)",
  },
  {
    id: "pick",
    number: "02",
    head: "Pick a route",
    title: "Choose a routing style",
    body: "Select a model by capability, cost tier, or latency target. The router scores every candidate and picks the winner with a reason you can read.",
    lang: "json",
    code: `{
  "model": "router/balanced",
  "routing": { "costCap": 1.0, "latTarget": 200 },
  "messages": [{ "role": "user", "content": "Plan the next step" }]
}`,
    accent: "var(--energy-1)",
  },
  {
    id: "read",
    number: "03",
    head: "Read the decision",
    title: "See why it chose",
    body: "Every response includes a routing trace: the candidates, the scores, the winner, and the fallback path. Debug without guessing.",
    lang: "json",
    code: `{
  "model": "router/balanced",
  "trace": {
    "winner": "Claude Opus",
    "scores": { "Claude Opus": 91, "ChatGPT Astra": 74 },
    "fallback": "ChatGPT Astra",
    "reason": "best capability fit under cost cap"
  }
}`,
    accent: "var(--energy-2)",
  },
];

export function HomeHowScene() {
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
        const t = (seq.current % 160) / 160;
        document.querySelectorAll<HTMLElement>("[data-how-connect]").forEach((el, i) => {
          const delay = (i % 3) * 0.2;
          const v = 0.5 + 0.5 * Math.sin((t + delay) * Math.PI * 2);
          el.style.opacity = String(0.85 + 0.15 * v);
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
    <section className="scene scene--how" aria-labelledby="how-title">
      <div className="scene__rail" data-how-rail>
        <span className="scene__rail-tag">Scene 08</span>
        <span className="scene__rail-line" data-how-rail-line />
      </div>

      <div className="how-scene">
        <div className="scene__eyebrow">How it works</div>
        <h2 id="how-title" className="how-scene__title">
          Three steps. Same API.
        </h2>
        <p className="how-scene__sub">
          Swap the base URL in your client. Everything else — auth, streaming, tool
          calls — is unchanged.
        </p>

        <div className="how-scene__steps" role="list" aria-label="How it works steps">
          {STEPS.map((step, idx) => (
            <div key={step.id} role="listitem" className={`how-step ${idx < 2 ? "how-step--entered" : ""}`} style={{ transitionDelay: `${idx * 0.15}s` }}>
              <span className="how-step__number" data-how-connect style={{ color: step.accent }}>{step.number}</span>
              <div className="how-step__body">
                <span className="how-step__head">{step.head}</span>
                <h3 className="how-step__title">{step.title}</h3>
                <p className="how-step__text">{step.body}</p>
              </div>
              <pre className="how-step__code" style={{ borderColor: step.accent }} tabIndex={0}>
                {step.code}
              </pre>
              {idx < 2 && (
                <div className="how-step__arrow" data-how-connect aria-hidden="true" style={{ background: step.accent }}>
                  <svg viewBox="0 0 24 24" className="how-step__arrow-icon">
                    <path d="M6 9l6 6 6-6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                </div>
              )}
            </div>
          ))}
        </div>

        <div className="how-scene__timeline">
          <svg viewBox="0 0 720 120" className="how-scene__timeline-svg" preserveAspectRatio="xMidYMid meet" aria-hidden="true">
            <defs>
              <linearGradient id={`how-tl-${flowId}`} x1="0" y1="0" x2="1" y2="0">
                <stop offset="0%" style={{ stopColor: "var(--energy-0)" }} stopOpacity="0.6" />
                <stop offset="50%" style={{ stopColor: "var(--energy-1)" }} stopOpacity="0.8" />
                <stop offset="100%" style={{ stopColor: "var(--energy-2)" }} stopOpacity="0.6" />
              </linearGradient>
            </defs>
            <path d="M 60 60 H 660" stroke="var(--energy-0)" strokeWidth="2" strokeDasharray="4 8" opacity="0.45" />
            <circle cx="60" cy="60" r="5" fill="var(--energy-0)" />
            <circle cx="360" cy="60" r="5" fill="var(--energy-1)" />
            <circle cx="660" cy="60" r="5" fill="var(--energy-2)" />
          </svg>
        </div>
      </div>
    </section>
  );
}
