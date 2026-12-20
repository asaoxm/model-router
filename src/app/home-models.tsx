import type { CSSProperties } from "react";
import { BrandMark } from "@/components/brand-mark";
import { MODEL_LOGOS, ModelMark, brandStyle } from "./home-model-logos";

const STEPS = [
  "Hosted or on your own machine, every family sits in one catalog.",
  "Each request is scored on cost, speed and skill.",
  "One model answers, and the trace says why.",
];

/**
 * Pinned scene: model marks fly in, orbit the router while the reader scrolls,
 * light up one by one, then fall into the core. Everything is driven by two
 * CSS variables that the scroll choreography writes (--scene-p while the
 * section enters, --pin-p while it is pinned), so nothing re-renders.
 */
export function HomeModelsScene() {
  return (
    <div className="models-pin__sticky">
      <div className="models-pin__copy">
        <p className="scene__eyebrow">Model universe</p>
        <h2 id="models-title" className="models-pin__title">
          Every model you know.
          <br />
          <em>One endpoint.</em>
        </h2>
        <p className="models-pin__lede">
          Claude, ChatGPT, Gemini, DeepSeek, Llama, Mistral and Qwen, from the cloud or from
          Ollama on your laptop. Keep scrolling: the router keeps the one that fits.
        </p>
        <ol className="models-pin__steps">
          {STEPS.map((step, index) => (
            <li key={step} className="models-pin__step" style={{ "--step": index } as CSSProperties}>
              <span className="models-pin__step-index" aria-hidden="true">
                {String(index + 1).padStart(2, "0")}
              </span>
              {step}
            </li>
          ))}
        </ol>
      </div>

      <div
        className="models-orbit"
        style={{ "--n": MODEL_LOGOS.length } as CSSProperties}
      >
        <div className="models-orbit__rings" aria-hidden="true">
          <span className="models-orbit__ring models-orbit__ring--outer" />
          <span className="models-orbit__ring models-orbit__ring--inner" />
        </div>
        <div className="models-orbit__tilt">
          <div className="models-orbit__spin">
            <ul className="models-orbit__plane" aria-label="Model families the router can use">
              {MODEL_LOGOS.map((logo, index) => (
                <li
                  key={logo.id}
                  className="models-orbit__slot"
                  data-winner={index === 0 ? "" : undefined}
                  style={{ "--i": index, ...brandStyle(logo) } as CSSProperties}
                >
                  <span className="models-orbit__counter">
                    <span className="models-orbit__logo">
                      <span className="models-orbit__chip">
                        <ModelMark logo={logo} className="models-orbit__mark" />
                      </span>
                      <span className="models-orbit__label">
                        {logo.name}
                        <span className="models-orbit__maker">{logo.maker}</span>
                      </span>
                    </span>
                  </span>
                </li>
              ))}
            </ul>
          </div>
          <div className="models-orbit__core" aria-hidden="true">
            <span className="models-orbit__core-pulse" />
            <BrandMark className="models-orbit__core-mark" />
          </div>
        </div>
      </div>

      <p className="models-pin__note">
        Product names and logos belong to their owners and are shown only to name the models the
        router can call.
      </p>
    </div>
  );
}
