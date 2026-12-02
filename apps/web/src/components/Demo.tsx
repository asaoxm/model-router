import { useState } from "react";
import { LazyMotion, MotionConfig, m } from "motion/react";
import { Icon } from "./Icon";

const loadFeatures = () => import("../lib/motion-features").then((mod) => mod.default);

const BASE_SIGNALS = ["short", "general-chat"];

export function Demo() {
  const [hasImage, setHasImage] = useState(false);
  const [usesTools, setUsesTools] = useState(false);

  const signals = [...BASE_SIGNALS, ...(hasImage ? ["image"] : []), ...(usesTools ? ["tools"] : [])];
  const chosen = hasImage ? "A vision-capable large model" : "A small, fast model";
  const reason = hasImage
    ? "The request carries an image, so the vision gate keeps only image-capable options."
    : usesTools
      ? "Tools are required, so options without tool support were filtered out before ordering."
      : "The prompt is short and general, so price-weighted balancing prefers the small option.";

  return (
    <section id="demo" className="section page" aria-labelledby="demo-title">
      <header className="section__head">
        <p className="eyebrow">Explain mode</p>
        <h2 id="demo-title" className="type-headline">
          A routing decision, in the open
        </h2>
        <p className="type-body-large muted">
          The same trace the gateway stores with a request. Explain mode prints it without calling any provider.
        </p>
      </header>

      <div className="decision" role="group" aria-label="Sample routing decision">
        <div className="decision__head">
          <div>
            <h3 className="type-title-large">Test routing</h3>
            <p className="type-body-medium muted">Shows the decision without calling any model.</p>
          </div>
          <span className="badge">Sample</span>
        </div>

        <div className="decision__controls">
          <div>
            <span className="type-label-large decision__label">Sample prompt</span>
            <p className="decision__prompt">Summarize this error message in one sentence.</p>
          </div>
          <div className="decision__switches">
            <label className="check">
              <input type="checkbox" checked={hasImage} onChange={(event) => setHasImage(event.target.checked)} />
              Has an image
            </label>
            <label className="check">
              <input type="checkbox" checked={usesTools} onChange={(event) => setUsesTools(event.target.checked)} />
              Uses tools
            </label>
          </div>
        </div>

        <div className="decision__body">
          <section aria-labelledby="chosen-heading">
            <h4 id="chosen-heading" className="type-label-medium muted uppercase">
              Chosen
            </h4>
            <MotionConfig reducedMotion="user">
              <LazyMotion features={loadFeatures} strict>
                <m.div
                  key={chosen}
                  className="decision__chosen"
                  initial={{ opacity: 0.55 }}
                  animate={{ opacity: 1 }}
                  transition={{ duration: 0.2, ease: [0.2, 0, 0, 1] }}
                >
                  <Icon name="checkCircle" />
                  <div>
                    <p className="type-body-large">{chosen}</p>
                    <p className="type-body-medium muted">{reason}</p>
                  </div>
                </m.div>
              </LazyMotion>
            </MotionConfig>
          </section>

          <section aria-labelledby="fallbacks-heading">
            <h4 id="fallbacks-heading" className="type-label-medium muted uppercase">
              If that fails, try in order
            </h4>
            <ol className="decision__list">
              <li>
                <span className="decision__rank">1</span>
                <span>Large option</span>
                <span className="muted">next in the fallback order</span>
              </li>
              <li>
                <span className="decision__rank">2</span>
                <span>Local option</span>
                <span className="muted">spare capacity · free</span>
              </li>
            </ol>
          </section>

          <section aria-labelledby="filtered-heading">
            <h4 id="filtered-heading" className="type-label-medium muted uppercase">
              Filtered out
            </h4>
            <ul className="decision__list decision__list--muted">
              <li>
                <span className="decision__rank">—</span>
                <span>A tiny hosted model</span>
                <span className="muted">below the context gate</span>
              </li>
              <li>
                <span className="decision__rank">—</span>
                <span>A no-tools endpoint</span>
                <span className="muted">requires tools</span>
              </li>
            </ul>
          </section>

          <section aria-labelledby="signals-heading">
            <h4 id="signals-heading" className="type-label-medium muted uppercase">
              Signals
            </h4>
            <div className="chips">
              {signals.map((signal) => (
                <span key={signal} className="chip">
                  {signal}
                </span>
              ))}
            </div>
            <p className="decision__footer type-label-medium">
              <span className="status-dot" aria-hidden="true" />
              Nothing was sent to a model.
            </p>
          </section>
        </div>
      </div>
    </section>
  );
}
