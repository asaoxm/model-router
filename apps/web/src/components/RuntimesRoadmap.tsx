const RUNTIMES = [
  {
    title: "Local Node server",
    body: "A real Hono server on port 8787 with SQLite on disk. The whole gateway works offline, including local model runtimes.",
    code: ["MODELROUTER_RUNTIME=local", "npm run dev"],
  },
  {
    title: "Cloudflare Workers",
    body: "The same app object, deployed with OpenNext. The catalog is published as data and storage moves to KV and D1.",
    code: ["npm run preview", "npm run deploy"],
  },
];

const ROADMAP = [
  {
    phase: "Phase 1",
    title: "Static gateway",
    body: "OpenAI-compatible routes, a synced catalog, deterministic policy, explain traces and dual runtimes.",
    status: "In progress",
  },
  {
    phase: "Phase 2",
    title: "Learned router",
    body: "A ranker trained on logged features, behind the same Router interface. Static policy stays the fallback.",
    status: "Next",
  },
  {
    phase: "Phase 3",
    title: "Edge and cloud",
    body: "Latency and throughput probes, durable health, and bandit-style exploration with replayable seeds.",
    status: "Planned",
  },
  {
    phase: "Phase 4",
    title: "RouterLM",
    body: "A small routing model that reads the prompt, with the static path kept as the safe default.",
    status: "Planned",
  },
];

export function RuntimesRoadmap() {
  return (
    <>
      <section id="runtimes" className="section page" aria-labelledby="runtimes-title">
        <header className="section__head">
          <p className="eyebrow">Run it where you work</p>
          <h2 id="runtimes-title" className="type-headline">
            One portable core, two runtimes
          </h2>
          <p className="type-body-large muted">
            The core imports no <code className="mono">node:*</code> or <code className="mono">cloudflare:*</code>{" "}
            modules. A lint rule and a test enforce it, so the local server cannot quietly depend on the edge.
          </p>
        </header>

        <div className="runtime-grid">
          {RUNTIMES.map((runtime) => (
            <article key={runtime.title} className="runtime">
              <h3 className="type-title-medium">{runtime.title}</h3>
              <p className="type-body-medium muted">{runtime.body}</p>
              <pre className="code type-label-medium">
                <code>{runtime.code.join("\n")}</code>
              </pre>
            </article>
          ))}
        </div>
      </section>

      <section id="roadmap" className="section page" aria-labelledby="roadmap-title">
        <header className="section__head">
          <p className="eyebrow">Roadmap</p>
          <h2 id="roadmap-title" className="type-headline">
            Small steps, stated plainly
          </h2>
          <p className="type-body-large muted">
            Every phase keeps the same seam: one router interface, one trace format, one catalog. Nothing below is
            presented as finished before its tests pass.
          </p>
        </header>

        <ol className="roadmap">
          {ROADMAP.map((item) => (
            <li key={item.phase} className="roadmap__item">
              <span className="roadmap__phase type-label-medium uppercase">{item.phase}</span>
              <h3 className="type-title-medium">{item.title}</h3>
              <p className="type-body-medium muted">{item.body}</p>
              <span className="badge">{item.status}</span>
            </li>
          ))}
        </ol>
      </section>
    </>
  );
}
