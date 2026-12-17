"use client";

import { useRef, useEffect, useId, useState, useCallback, memo } from "react";

interface FaqItem {
  q: string;
  a: string;
}

const FAQ_ITEMS: FaqItem[] = [
  {
    q: "Do I need to change my client code?",
    a: "No. Adaptive ModelPilot speaks the OpenAI API. You change the base URL and keep the same SDK, the same streaming, the same tool-calling pattern.",
  },
  {
    q: "What does the router actually decide?",
    a: "For each request it scores every candidate model against your chosen policy — cost, latency, capability fit — and picks the winner. The decision, the scores, and the runners-up are all in the trace.",
  },
  {
    q: "Can I run it locally?",
    a: "Yes. The same codebase runs fully locally in Node with SQLite, and on Workers. Develop on your machine, deploy to the edge when you are ready.",
  },
  {
    q: "Where do my provider keys live?",
    a: "Only in the gateway. The console never renders them, and prompts are logged only when you turn prompt logging on. Signing out revokes every device.",
  },
];

function FaqAccordionItem({
  item,
  index,
  isOpen,
  onToggle,
}: {
  item: FaqItem;
  index: number;
  isOpen: boolean;
  onToggle: (index: number) => void;
}) {
  const id = useId();
  const contentRef = useRef<HTMLDivElement | null>(null);
  const [contentHeight, setContentHeight] = useState<number | null>(null);

  useEffect(() => {
    if (!contentRef.current) return;
    setContentHeight(contentRef.current.scrollHeight);
  }, [item.a]);

  useEffect(() => {
    if (contentRef.current) {
      contentRef.current.style.height = isOpen ? `${contentHeight}px` : "0px";
    }
  }, [isOpen, contentHeight]);

  return (
    <div role="listitem" className={`faq-item ${isOpen ? "faq-item--open" : ""}`} style={{ transitionDelay: `${index * 0.05}s` }}>
      <button
        type="button"
        id={`faq-trigger-${id}`}
        className="faq-trigger"
        onClick={() => onToggle(index)}
        aria-expanded={isOpen}
        aria-controls={`faq-content-${id}`}
      >
        <span className="faq-trigger__q">{item.q}</span>
        <svg className="faq-trigger__chevron" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M6 9l6 6 6-6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      <div
        id={`faq-content-${id}`}
        ref={contentRef}
        className="faq-content"
        role="region"
        aria-labelledby={`faq-trigger-${id}`}
      >
        <p className="faq-content__a">{item.a}</p>
      </div>
    </div>
  );
}

const MemoizedFaqItem = memo(FaqAccordionItem);

export function HomeFaqScene() {
  const [open, setOpen] = useState<number | null>(null);
  const toggle = useCallback((index: number) => {
    setOpen((prev) => (prev === index ? null : index));
  }, []);

  useEffect(() => {
    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches ?? false;
    if (!reduced) return;
    document.querySelectorAll<HTMLElement>("[data-faq-reveal]").forEach((el) => {
      el.style.opacity = "1";
      el.style.transform = "none";
    });
  }, []);

  return (
    <section className="scene scene--faq" aria-labelledby="faq-title">
      <div className="scene__rail" data-faq-rail>
        <span className="scene__rail-tag">Scene 11</span>
        <span className="scene__rail-line" data-faq-rail-line />
      </div>

      <div className="faq-scene">
        <div className="scene__eyebrow">Straight answers</div>
        <h2 id="faq-title" className="faq-scene__title">
          Straight answers.
        </h2>
        <p className="faq-scene__sub">
          Common questions about the Adaptive ModelPilot gateway, routing, and runtimes.
        </p>

        <div className="faq-list" role="list" aria-label="Frequently asked questions">
          {FAQ_ITEMS.map((item, idx) => (
            <MemoizedFaqItem
              key={idx}
              item={item}
              index={idx}
              isOpen={open === idx}
              onToggle={toggle}
            />
          ))}
        </div>
      </div>
    </section>
  );
}
