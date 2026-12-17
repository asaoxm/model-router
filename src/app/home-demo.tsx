"use client";

import { useRef, useEffect, useId, useState } from "react";

export type DemoLang = "curl" | "ts" | "py";

interface DemoSample {
  lang: DemoLang;
  label: string;
  code: string;
}

const SAMPLES: DemoSample[] = [
  {
    lang: "curl",
    label: "curl",
    code: `curl https://router.example/chat/completions \\
  -H "Authorization: Bearer \\$MODELROUTER_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{
    "model": "router/balanced",
    "messages": [{ "role": "user", "content": "Say hello" }]
  }'`,
  },
  {
    lang: "ts",
    label: "TypeScript",
    code: `import OpenAI from "openai";

const oai = new OpenAI({
  baseURL: "https://router.example/v1",
  apiKey: process.env.MODELROUTER_KEY,
});

const res = await oai.chat.completions.create({
  model: "router/balanced",
  messages: [{ role: "user", content: "Say hello" }],
});

console.log(res.choices[0].message);
// trace available on the response headers`,
  },
  {
    lang: "py",
    label: "Python",
    code: `from openai import OpenAI

client = OpenAI(
    base_url="https://router.example/v1",
    api_key=os.environ["MODELROUTER_KEY"],
)

res = client.chat.completions.create(
    model="router/balanced",
    messages=[{"role": "user", "content": "Say hello"}],
)

print(res.choices[0].message)`,
  },
];

const RESPONSE_SAMPLES: Record<DemoLang, string> = {
  curl: `HTTP/1.1 200 OK
Content-Type: application/json

{
  "id": "chatcmpl-9x2k4",
  "object": "chat.completion",
  "created": 1730000000,
  "model": "router/balanced",
  "choices": [
    {
      "index": 0,
      "message": {
        "role": "assistant",
        "content": "Hello! How can I help you today?"
      },
      "finish_reason": "stop"
    }
  ]
}`,
  ts: `{
  id: "chatcmpl-9x2k4",
  object: "chat.completion",
  created: 1730000000,
  model: "router/balanced",
  choices: [{
    index: 0,
    message: {
      role: "assistant",
      content: "Hello! How can I help you today?"
    },
    finish_reason: "stop"
  }]
}`,
  py: `{
  "id": "chatcmpl-9x2k4",
  "object": "chat.completion",
  "created": 1730000000,
  "model": "router/balanced",
  "choices": [
    {
      "index": 0,
      "message": {
        "role": "assistant",
        "content": "Hello! How can I help you today?"
      },
      "finish_reason": "stop"
    }
  ]
}`,
};

const TRACE_SAMPLE: Record<DemoLang, string> = {
  curl: `routing:
  winner: Claude Opus
  scores:
    Claude Opus: 91
    ChatGPT Astra: 74
  fallback: ChatGPT Astra
  reason: best capability fit under cost cap`,
  ts: `routing: {
  winner: "Claude Opus",
  scores: { "Claude Opus": 91, "ChatGPT Astra": 74 },
  fallback: "ChatGPT Astra",
  reason: "best capability fit under cost cap",
}`,
  py: `routing: {
  winner: "Claude Opus",
  scores: { "Claude Opus": 91, "ChatGPT Astra": 74 },
  fallback: "ChatGPT Astra",
  reason: "best capability fit under cost cap",
}`,
};

export type HomeDemoSceneProps = {
  lang: DemoLang;
  onLangChange: (l: DemoLang) => void;
};

export function HomeDemoScene({ lang, onLangChange }: HomeDemoSceneProps) {
  const seq = useRef<number | null>(null);
  const raf = useRef<number | null>(null);
  const reduced = useRef(false);
  const flowId = useId();
  const currentLang = lang;
  const [copied, setCopied] = useState(false);

  const sample = SAMPLES.find((s) => s.lang === lang)!;

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(sample.code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1400);
    } catch {
      setCopied(false);
    }
  };

  useEffect(() => {
    reduced.current = window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches ?? false;
  }, []);

  useEffect(() => {
    if (reduced.current) return;
    seq.current = 0;
    function step() {
      seq.current = (seq.current ?? 0) + 1;
      if (seq.current !== null) {
        const t = (seq.current % 140) / 140;
        document.querySelectorAll<HTMLElement>("[data-demo-env]").forEach((el, i) => {
          const delay = (i % 2) * 0.5;
          const v = 0.5 + 0.5 * Math.sin((t + delay) * Math.PI * 2);
          el.style.setProperty("--demo-env-alpha", String(0.08 + 0.18 * v));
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
    <section className="scene scene--demo" aria-labelledby="demo-title">
      <div className="scene__rail" data-demo-rail>
        <span className="scene__rail-tag">Scene 09</span>
        <span className="scene__rail-line" data-demo-rail-line />
      </div>

      <div className="demo-scene">
        <div className="scene__eyebrow">Live example</div>
        <h2 id="demo-title" className="demo-scene__title">
          Point your client. Send a message. Read the trace.
        </h2>
        <p className="demo-scene__sub">
          The same OpenAI SDK call, routed through Adaptive ModelPilot. The trace shows which
          model was chosen and why.
        </p>

        <div className="demo-scene__stage">
          <div className="demo-scene__env" data-demo-env style={{ "--demo-env-color": "var(--energy-0)" } as React.CSSProperties}>
            <div className="demo-scene__env-bar" />
            <div className="demo-scene__env-dots" aria-hidden="true">
              <span className="demo-scene__env-dot" style={{ background: "var(--energy-0)" }} />
              <span className="demo-scene__env-dot" style={{ background: "var(--energy-1)" }} />
              <span className="demo-scene__env-dot" style={{ background: "var(--energy-2)" }} />
            </div>
          </div>

          <div className="demo-scene__grid">
            <div className="demo-scene__left">
              <div className="demo-scene__tabs" role="tablist" aria-label="Code language">
                {SAMPLES.map((s) => (
                  <button
                    key={s.lang}
                    type="button"
                    role="tab"
                    className={`demo-tab ${lang === s.lang ? "demo-tab--active" : ""}`}
                    aria-selected={lang === s.lang}
                    onClick={() => onLangChange(s.lang)}
                  >
                    {s.label}
                  </button>
                ))}
              </div>

              <div className="demo-code-block">
                <div className="demo-code-block__head">
                  <span className="demo-code-block__lang">{SAMPLES.find((s) => s.lang === currentLang)!.label}</span>
                  <button
                    type="button"
                    className="demo-code-block__copy"
                    onClick={copy}
                    aria-label={copied ? "Copied" : "Copy code"}
                  >
                    <span className="demo-code-block__copy-icon" aria-hidden="true">
                      {copied ? "✓" : "⎘"}
                    </span>
                    <span className="demo-code-block__copy-label">{copied ? "Copied" : "Copy"}</span>
                  </button>
                </div>
                <pre className="demo-code-block__pre" tabIndex={0}>
                  <code>{SAMPLES.find((s) => s.lang === currentLang)!.code}</code>
                </pre>
              </div>

              <div className="demo-scene__meta">
                <span className="badge">Illustrative example</span>
                <span className="demo-scene__meta-note">No API call is executed on this page.</span>
              </div>
            </div>

            <div className="demo-scene__right">
              <div className="demo-response">
                <div className="demo-response__head">
                  <span className="demo-response__label">Response</span>
                  <span className="demo-response__status" style={{ background: "var(--energy-2)", color: "rgba(18,20,26,0.9)" }}>200 OK</span>
                </div>
                <pre className="demo-response__pre" tabIndex={0}>
                  <code>{RESPONSE_SAMPLES[currentLang]}</code>
                </pre>
              </div>

              <div className="demo-trace">
                <div className="demo-trace__head">
                  <span className="demo-trace__label">Routing trace</span>
                  <span className="demo-trace__tag">explainable</span>
                </div>
                <pre className="demo-trace__pre" tabIndex={0}>
                  <code>{TRACE_SAMPLE[currentLang]}</code>
                </pre>
              </div>
            </div>
          </div>
        </div>

        <div className="demo-scene__bottom">
          <svg viewBox="0 0 720 60" className="demo-scene__bottom-svg" preserveAspectRatio="xMidYMid meet" aria-hidden="true">
            <defs>
              <linearGradient id={`demo-bot-${flowId}`} x1="0" y1="0" x2="1" y2="0">
                <stop offset="0%" style={{ stopColor: "var(--energy-0)" }} stopOpacity="0.4" />
                <stop offset="50%" style={{ stopColor: "var(--energy-2)" }} stopOpacity="0.6" />
                <stop offset="100%" style={{ stopColor: "var(--energy-4)" }} stopOpacity="0.4" />
              </linearGradient>
            </defs>
            <path d="M 40 30 H 680" stroke="var(--energy-2)" strokeWidth="2" strokeDasharray="6 8" opacity="0.5" />
            <circle r="4" fill="var(--energy-0)" opacity="0.9">
              <animateMotion dur="3s" repeatCount="indefinite" path="M 40 30 H 680" />
            </circle>
          </svg>
        </div>
      </div>
    </section>
  );
}
