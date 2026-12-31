import { CONSOLE_URL, LOGIN_URL } from "../lib/links";

const QUESTIONS = [
  {
    question: "Does this compete with OpenRouter?",
    answer:
      "No. This is an independent project that suggests a model for your task and improves your prompt. It sells no model access and is not affiliated with OpenRouter. It accepts the same request format, so you can use OpenRouter with your own key.",
  },
  {
    question: "Where do model prices and limits come from?",
    answer:
      "A catalog snapshot built from open sources (models.dev, with attribution) and refreshed by one command. Prices are stored as integer pico-USD per token and every fact keeps its source and fetch time.",
  },
  {
    question: "Does the gateway store my prompts?",
    answer:
      "No. Requests are logged with features and the routing trace, but prompt and completion text is stored only when prompt logging is explicitly enabled. Provider keys are redacted from logs and never rendered in the console.",
  },
  {
    question: "Can it run without any provider keys?",
    answer:
      "Routing decisions can be explained without an upstream call. Sending a chat completion still needs a key for the provider you route to, or a local runtime that costs nothing.",
  },
  {
    question: "Is the routing learned?",
    answer:
      "In Phase 1 routing is static and deterministic: policy, hard gates, ordering and a seeded tie-break. The learned ranker is an offline artifact behind the same interface, and it must earn its place against the static rules.",
  },
];

export function FaqCta() {
  return (
    <>
      <section id="faq" className="section page" aria-labelledby="faq-title">
        <header className="section__head">
          <p className="eyebrow">Questions</p>
          <h2 id="faq-title" className="type-headline">
            Straight answers
          </h2>
        </header>

        <div className="faq">
          {QUESTIONS.map((item) => (
            <details key={item.question} className="faq__item">
              <summary className="type-body-large">{item.question}</summary>
              <p className="type-body-medium muted">{item.answer}</p>
            </details>
          ))}
        </div>
      </section>

      <section className="cta page" aria-labelledby="cta-title">
        <div>
          <h2 id="cta-title" className="type-headline">
            Point your client at one base URL
          </h2>
          <p className="type-body-large">Open the console to see the catalog, the policy and the trace behind a request.</p>
        </div>
        <div className="cta__actions">
          <a className="btn btn--filled" href={CONSOLE_URL}>
            Open console
          </a>
          <a className="btn btn--outlined" href={LOGIN_URL}>
            Sign in
          </a>
        </div>
      </section>
    </>
  );
}
