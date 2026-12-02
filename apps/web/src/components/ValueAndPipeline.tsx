import { Icon, type IconName } from "./Icon";

const VALUES = [
  {
    title: "Your client stays the same",
    body: "Point an OpenAI SDK at the gateway and keep streaming, tools and JSON mode. The wire format is the product.",
  },
  {
    title: "Every choice has a reason",
    body: "Parse, filter and order are pure functions. Each rejected provider option carries the gate that rejected it.",
  },
  {
    title: "Local or edge, one core",
    body: "The same TypeScript runs on a Node server and Cloudflare Workers. Runtime code lives in adapters, not the core.",
  },
];

const STAGES = [
  ["parse", "Read the model reference and its catalog and routing variants."],
  ["expand", "Turn virtual models and policy rules into an ordered model list."],
  ["resolve", "Map canonical ids and aliases to provider options."],
  ["filter", "Apply hard gates: status, keys, modalities, context, price, policy."],
  ["order", "Apply order or sort, otherwise seeded price-weighted balancing."],
  ["chain", "Cap the attempt list and hand it to the executor."],
];

const FEATURES: Array<{ icon: IconName; title: string; body: string }> = [
  {
    icon: "filter",
    title: "Hard gates with reasons",
    body: "Status, key availability, modality, context fit, max price, ZDR, data collection and the circuit breaker.",
  },
  {
    icon: "casino",
    title: "Seeded balancing",
    body: "Default ordering is price-weighted and deterministic given a seed. Setting order or sort disables balancing.",
  },
  {
    icon: "route",
    title: "Failover with a stop rule",
    body: "Fallbacks continue until the first real content chunk reaches the client. After that, errors stay in-stream.",
  },
  {
    icon: "calculate",
    title: "Money without floats",
    body: "Prices are integer pico-USD per token, so totals never drift and cents stay exact at the edge.",
  },
  {
    icon: "database",
    title: "Catalog as data",
    body: "A synced snapshot, not a bundled JSON parse. Endpoints carry price, limits and capabilities per provider.",
  },
  {
    icon: "eyeOff",
    title: "Prompts stay private",
    body: "Prompts and completions are never logged unless prompt logging is explicitly turned on, and keys are redacted.",
  },
];

export function ValueAndPipeline() {
  return (
    <>
      <section className="values page" aria-label="Why ModelRouter">
        {VALUES.map((value) => (
          <article key={value.title} className="value">
            <h2 className="type-title-medium">{value.title}</h2>
            <p className="type-body-medium muted">{value.body}</p>
          </article>
        ))}
      </section>

      <section id="how-it-works" className="section page" aria-labelledby="pipeline-title">
        <header className="section__head">
          <p className="eyebrow">The pipeline</p>
          <h2 id="pipeline-title" className="type-headline">
            Six pure stages, one ordered attempt list
          </h2>
          <p className="type-body-large muted">
            Routing is a function of the request, the catalog snapshot, the policy and a seed. Replay it and you get
            the same plan, byte for byte.
          </p>
        </header>

        <ol className="pipeline">
          {STAGES.map(([stage, description], index) => (
            <li key={stage} className="pipeline__step">
              <span className="pipeline__number type-label-large" aria-hidden="true">
                {index + 1}
              </span>
              <div>
                <h3 className="type-title-medium mono">{stage}</h3>
                <p className="type-body-medium muted">{description}</p>
              </div>
            </li>
          ))}
        </ol>
      </section>

      <section id="features" className="section page" aria-labelledby="features-title">
        <header className="section__head">
          <p className="eyebrow">What is built in</p>
          <h2 id="features-title" className="type-headline">
            The boring parts, done deliberately
          </h2>
        </header>

        <div className="feature-grid">
          {FEATURES.map((feature) => (
            <article key={feature.title} className="feature">
              <Icon name={feature.icon} className="feature__icon" />
              <h3 className="type-title-medium">{feature.title}</h3>
              <p className="type-body-medium muted">{feature.body}</p>
            </article>
          ))}
        </div>
      </section>
    </>
  );
}
