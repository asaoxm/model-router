import { useEffect, useState } from "react";
import { AnimatePresence, LazyMotion, MotionConfig, m } from "motion/react";
import { CONSOLE_URL, LOGIN_URL } from "../lib/links";
import { ThemeToggle } from "./ThemeToggle";

const loadFeatures = () => import("../lib/motion-features").then((mod) => mod.default);

const NAV = [
  { id: "product", label: "Product" },
  { id: "how-it-works", label: "How it works" },
  { id: "demo", label: "Demo" },
  { id: "roadmap", label: "Roadmap" },
  { id: "faq", label: "FAQ" },
] as const;

export function TopBar() {
  const [active, setActive] = useState<string>("");
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (typeof IntersectionObserver === "undefined") return;
    const sections = NAV.map((item) => document.getElementById(item.id)).filter(
      (element): element is HTMLElement => element !== null,
    );

    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries
          .filter((entry) => entry.isIntersecting)
          .sort((a, b) => b.intersectionRatio - a.intersectionRatio)[0];
        if (visible) setActive(visible.target.id);
      },
      { rootMargin: "-35% 0px -55% 0px", threshold: [0, 0.25, 0.5, 1] },
    );
    for (const section of sections) observer.observe(section);
    return () => observer.disconnect();
  }, []);

  return (
    <header className="top-bar">
      <div className="top-bar__inner page">
        <a href="#main" className="brand">
          <img className="brand__mark" src="/favicon.svg" alt="" aria-hidden="true" draggable={false} />
          <span className="brand__name">ModelRouter</span>
        </a>

        <nav className="top-nav" aria-label="Sections">
          {NAV.map((item) => (
            <a
              key={item.id}
              href={`#${item.id}`}
              className="top-nav__link"
              aria-current={active === item.id ? "true" : undefined}
            >
              {item.label}
            </a>
          ))}
        </nav>

        <div className="top-bar__end">
          <ThemeToggle />
          <div className="top-bar__actions">
            <a className="btn btn--text" href={LOGIN_URL}>
              Sign in
            </a>
            <a className="btn btn--filled" href={CONSOLE_URL}>
              Open console
            </a>
          </div>
          <button
            type="button"
            className="top-bar__menu"
            aria-expanded={open}
            aria-controls="mobile-nav"
            aria-label={open ? "Close menu" : "Open menu"}
            onClick={() => setOpen((value) => !value)}
          >
            <span aria-hidden="true" className={open ? "hamburger hamburger--open" : "hamburger"} />
          </button>
        </div>
      </div>

      <MotionConfig reducedMotion="user">
        <LazyMotion features={loadFeatures} strict>
          <AnimatePresence initial={false}>
            {open ? (
              <m.nav
                id="mobile-nav"
                key="mobile-nav"
                className="mobile-nav page"
                aria-label="Sections"
                initial={{ opacity: 0, y: -8 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -8 }}
                transition={{ duration: 0.18, ease: [0.2, 0, 0, 1] }}
              >
                {NAV.map((item) => (
                  <a key={item.id} href={`#${item.id}`} onClick={() => setOpen(false)}>
                    {item.label}
                  </a>
                ))}
                <a href={LOGIN_URL} onClick={() => setOpen(false)}>
                  Sign in
                </a>
              </m.nav>
            ) : null}
          </AnimatePresence>
        </LazyMotion>
      </MotionConfig>
    </header>
  );
}
