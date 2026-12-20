"use client";

import { useEffect, useState } from "react";
import { HomeHero } from "./home-hero";
import { HomeBackdrop } from "./home-backdrop";
import { HomeModelsScene } from "./home-models";
import { HomeNav } from "./home-nav";
import { HomeFooter } from "./home-footer";
import { HomeBackToTop } from "./home-back-to-top";
import { HomeFlagshipScene } from "./home-flagship";
import { HomeStaticVsLearnedScene } from "./home-static";
import { HomeTraceScene } from "./home-trace";
import { HomeRuntimesScene } from "./home-runtimes";
import { HomeCatalogScene } from "./home-catalog";
import { HomeSecurityScene } from "./home-security";
import { HomeHowScene } from "./home-how";
import { HomeRoadmapScene } from "./home-roadmap";
import { HomeFaqScene } from "./home-faq";
import { HomeCtaScene } from "./home-cta";
import { HomeRouterScene, type Strategy } from "./home-router";
import { HomeDemoScene, type DemoLang } from "./home-demo";
import { useHomeScrollChoreography } from "./home-motion";

export function HomePageShell() {
  const [strategy, setStrategy] = useState<Strategy>("balanced");
  const [demoLang, setDemoLang] = useState<DemoLang>("curl");

  // Scroll-linked stage: writes CSS variables, no render work per frame.
  useHomeScrollChoreography();

  // Reveal each scene once as it enters the viewport. CSS owns the animation,
  // so reduced-motion users get the static end state without any JS work.
  useEffect(() => {
    const wrappers = Array.from(
      document.querySelectorAll<HTMLElement>("[data-scene-reveal]"),
    );
    if (typeof IntersectionObserver === "undefined") {
      wrappers.forEach((el) => el.classList.add("is-revealed"));
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (!entry.isIntersecting) return;
          entry.target.classList.add("is-revealed");
          observer.unobserve(entry.target);
        });
      },
      { rootMargin: "0px 0px -10% 0px", threshold: 0.05 },
    );
    wrappers.forEach((el) => observer.observe(el));
    return () => observer.disconnect();
  }, []);

  return (
    <div className="homepage dark" data-homepage>
      <HomeBackdrop />
      <HomeNav />

      <main>
        <HomeHero />

        <section
          data-pin-scene
          data-scroll-scene
          data-backdrop="1"
          className="models-pin"
          aria-labelledby="models-title"
        >
          <HomeModelsScene />
        </section>

        <section
          data-scene-reveal="flagship"
          data-backdrop="1"
          data-scroll-scene
          className="scene-wrap scene-wrap--flagship"
        >
          <HomeFlagshipScene />
        </section>

        <section
          data-scene-reveal="0"
          data-backdrop="1"
          data-scroll-scene
          data-spot="orbit"
          className="scene-wrap"
        >
          <HomeRouterScene strategy={strategy} onStrategyChange={setStrategy} />
        </section>

        <section
          data-scene-reveal="1"
          data-backdrop="2"
          data-scroll-scene
          data-spot="sweep"
          className="scene-wrap"
        >
          <HomeStaticVsLearnedScene />
        </section>

        <section
          data-scene-reveal="2"
          data-backdrop="2"
          data-scroll-scene
          data-spot="rise"
          className="scene-wrap"
        >
          <HomeTraceScene />
        </section>

        <section
          data-scene-reveal="3"
          data-backdrop="0"
          data-scroll-scene
          data-spot="diagonal"
          className="scene-wrap"
        >
          <HomeRuntimesScene />
        </section>

        <section
          data-scene-reveal="4"
          data-backdrop="3"
          data-scroll-scene
          data-spot="sweep-rev"
          className="scene-wrap"
        >
          <HomeCatalogScene />
        </section>

        <section
          data-scene-reveal="5"
          data-backdrop="3"
          data-scroll-scene
          data-spot="drop"
          className="scene-wrap"
        >
          <HomeSecurityScene />
        </section>

        <section
          data-scene-reveal="6"
          data-backdrop="2"
          data-scroll-scene
          data-spot="rise"
          className="scene-wrap"
        >
          <HomeHowScene />
        </section>

        <section
          data-scene-reveal="7"
          data-backdrop="2"
          data-scroll-scene
          data-spot="sweep"
          className="scene-wrap"
        >
          <HomeDemoScene lang={demoLang} onLangChange={setDemoLang} />
        </section>

        <section
          data-scene-reveal="8"
          data-backdrop="3"
          data-scroll-scene
          data-spot="diagonal"
          className="scene-wrap"
        >
          <HomeRoadmapScene />
        </section>

        <section
          data-scene-reveal="9"
          data-backdrop="3"
          data-scroll-scene
          data-spot="drop"
          className="scene-wrap"
        >
          <HomeFaqScene />
        </section>

        <section
          data-scene-reveal="10"
          data-backdrop="4"
          data-scroll-scene
          data-spot="rise"
          className="scene-wrap"
        >
          <HomeCtaScene />
        </section>
      </main>

      <HomeFooter />
      <HomeBackToTop />
    </div>
  );
}
