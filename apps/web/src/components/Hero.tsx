import { useEffect, useState } from "react";
import { catalogStats } from "../generated/stats";
import { CONSOLE_URL } from "../lib/links";
import { formatCount } from "../lib/format";

function RoutingGraph() {
  const [paused, setPaused] = useState(false);
  const [reduced, setReduced] = useState(false);

  useEffect(() => {
    const query = window.matchMedia("(prefers-reduced-motion: reduce)");
    const sync = () => setReduced(query.matches);
    sync();
    query.addEventListener("change", sync);
    return () => query.removeEventListener("change", sync);
  }, []);

  return (
    <figure className={paused ? "graph graph--paused" : "graph"}>
      <svg
        viewBox="0 0 640 320"
        role="img"
        aria-labelledby="graph-title graph-desc"
        className="graph__svg"
      >
        <title id="graph-title">A request routed to one of three provider options</title>
        <desc id="graph-desc">
          A chat completion request reaches the static router. It picks the large provider option, keeps a small
          option as the first fallback and a local option as the second, and records the reason for each choice.
        </desc>

        <g className="graph__request">
          <rect x="8" y="124" width="150" height="72" rx="12" />
          <text x="24" y="152" className="graph__label">
            POST /chat
          </text>
          <text x="24" y="176" className="graph__muted">
            + /completions
          </text>
        </g>

        <g className="graph__router">
          <rect x="214" y="112" width="150" height="96" rx="16" />
          <text x="232" y="144" className="graph__label">
            Static router
          </text>
          <text x="232" y="168" className="graph__muted">
            6 pure stages
          </text>
          <text x="232" y="188" className="graph__muted">
            seed 42
          </text>
        </g>

        <path className="graph__line graph__line--chosen" d="M364 148 C 400 148, 404 72, 440 72" />
        <path className="graph__line" d="M364 160 C 400 160, 404 160, 440 160" />
        <path className="graph__line" d="M364 172 C 400 172, 404 248, 440 248" />

        {reduced || paused ? null : (
          <circle className="graph__pulse" r="4">
            <animateMotion dur="4s" repeatCount="indefinite" path="M364 148 C 400 148, 404 72, 440 72" />
          </circle>
        )}

        <g className="graph__node graph__node--chosen">
          <rect x="440" y="40" width="192" height="64" rx="12" />
          <text x="456" y="66" className="graph__label">
            Large option
          </text>
          <text x="456" y="88" className="graph__muted">
            chosen · reason recorded
          </text>
        </g>

        <g className="graph__node">
          <rect x="440" y="128" width="192" height="64" rx="12" />
          <text x="456" y="154" className="graph__label">
            Small option
          </text>
          <text x="456" y="176" className="graph__muted">
            fallback 1
          </text>
        </g>

        <g className="graph__node">
          <rect x="440" y="216" width="192" height="64" rx="12" />
          <text x="456" y="242" className="graph__label">
            Local option
          </text>
          <text x="456" y="264" className="graph__muted">
            fallback 2 · free
          </text>
        </g>
      </svg>

      {/* Below 600 px the SVG labels would scale below 8 px, so the same
          decision is shown as ordinary text instead. */}
      <ol className="graph__steps" aria-label="Sample routing decision">
        <li>
          <span className="graph__step">Request</span>
          <span>POST /chat/completions</span>
        </li>
        <li>
          <span className="graph__step">Static router</span>
          <span>6 pure stages · seed 42</span>
        </li>
        <li className="graph__steps--chosen">
          <span className="graph__step">Chosen</span>
          <span>Large option · reason recorded</span>
        </li>
        <li>
          <span className="graph__step">Fallback</span>
          <span>Small option, then local</span>
        </li>
      </ol>

      <figcaption className="graph__caption">
        <span className="status-dot" aria-hidden="true" />
        Nothing was sent to a model.
        {reduced ? null : (
          <button
            type="button"
            className="btn btn--text btn--small graph__pause"
            aria-pressed={paused}
            onClick={() => setPaused((value) => !value)}
          >
            {paused ? "Resume animation" : "Pause animation"}
          </button>
        )}
      </figcaption>
    </figure>
  );
}

export function Hero() {
  const models = formatCount(catalogStats.models);
  const endpoints = formatCount(catalogStats.endpoints);
  const providers = formatCount(catalogStats.providers);

  return (
    <section id="product" className="hero page" aria-labelledby="hero-title">
      <div className="hero__copy">
        <p className="eyebrow">Static routing, fully explained</p>
        <h1 id="hero-title" className="type-display">
          One endpoint. Every model. A decision you can read.
        </h1>
        <p className="type-body-large hero__lede">
          ModelRouter is an OpenAI-compatible gateway with a deterministic router. Change your base URL, keep your
          client, and see exactly why each request went where it did.
        </p>
        <div className="hero__actions">
          <a className="btn btn--filled" href={CONSOLE_URL}>
            Open console
          </a>
          <a className="btn btn--outlined" href="#demo">
            See a routing decision
          </a>
        </div>
        {models && endpoints && providers ? (
          <p className="hero__catalog type-label-medium">
            <strong>{endpoints}</strong> endpoints · <strong>{models}</strong> models ·{" "}
            <strong>{providers}</strong> providers in the catalog
          </p>
        ) : null}
      </div>

      <RoutingGraph />
    </section>
  );
}
