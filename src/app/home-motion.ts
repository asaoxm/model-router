"use client";

import { useEffect } from "react";

const clamp01 = (value: number) => (value < 0 ? 0 : value > 1 ? 1 : value);

/**
 * Scroll choreography for the marketing page.
 *
 * A single rAF-throttled scroll listener writes CSS custom properties instead
 * of React state, so every scene moves with pure CSS. Nothing re-renders while
 * the page scrolls.
 *
 *   --home-progress  whole-page progress, 0..1 (nav progress bar, ambient light)
 *   --hero-p         how far the hero has scrolled past, 0..1
 *   --scene-p        per-section viewport progress, 0..1
 *   --scene-focus    per-section emphasis, 0 at the edges, 1 at center
 *   --pin-p          progress through a pinned section, 0..1
 *   --track-x        horizontal offset for a pinned card runway
 *   --parallax-y     decorative-layer drift in pixels
 *   --spot-x/y       scroll-linked spotlight position inside a scene, in %
 */

const TAU = Math.PI * 2;

/**
 * Each scene walks the spotlight along a different path so no two sections
 * light up the same way. Progress is the scene's travel through the viewport.
 */
function spotlightPoint(variant: string, p: number): [number, number] {
  switch (variant) {
    case "sweep":
      return [8 + 84 * p, 32];
    case "sweep-rev":
      return [92 - 84 * p, 38];
    case "drop":
      return [50 + Math.sin(p * Math.PI) * 14, 4 + 62 * p];
    case "rise":
      return [50 - Math.sin(p * Math.PI) * 10, 96 - 62 * p];
    case "orbit":
      return [50 + Math.cos(p * TAU) * 30, 44 + Math.sin(p * TAU) * 20];
    case "diagonal":
      return [6 + 88 * p, 6 + 76 * p];
    default:
      return [50, 30 + 40 * p];
  }
}
export function useHomeScrollChoreography() {
  useEffect(() => {
    const root = document.querySelector<HTMLElement>("[data-homepage]");
    if (!root) return;

    if (window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches) {
      root.dataset.motion = "reduced";
      return;
    }

    const hero = root.querySelector<HTMLElement>("[data-hero-scene]");
    const scenes = Array.from(root.querySelectorAll<HTMLElement>("[data-scroll-scene]"));
    const pins = Array.from(root.querySelectorAll<HTMLElement>("[data-pin-scene]"));
    const layers = Array.from(root.querySelectorAll<HTMLElement>("[data-parallax]"));
    const tracks = Array.from(root.querySelectorAll<HTMLElement>("[data-hscroll]"));
    const spotScenes = Array.from(root.querySelectorAll<HTMLElement>("[data-spot]"));

    let frame = 0;
    let runwayPadding = 0;

    const measureRunwayPadding = () => {
      const view = tracks[0]?.closest<HTMLElement>("[data-hscroll-view]");
      if (!view) return;
      const style = window.getComputedStyle(view);
      runwayPadding =
        (Number.parseFloat(style.paddingLeft) || 0) +
        (Number.parseFloat(style.paddingRight) || 0);
    };

    const write = () => {
      frame = 0;
      const vh = window.innerHeight || 1;
      const max = Math.max(1, document.documentElement.scrollHeight - vh);
      root.style.setProperty("--home-progress", clamp01(window.scrollY / max).toFixed(4));

      if (hero) {
        const rect = hero.getBoundingClientRect();
        hero.style.setProperty(
          "--hero-p",
          clamp01(-rect.top / Math.max(1, rect.height)).toFixed(4),
        );
      }

      for (const scene of scenes) {
        const rect = scene.getBoundingClientRect();
        const progress = clamp01((vh - rect.top) / Math.max(1, vh + rect.height));
        scene.style.setProperty("--scene-p", progress.toFixed(4));
        // Emphasis peaks while the chapter is centered in the viewport, so the
        // rail and eyebrow respond to reading position without moving layout.
        scene.style.setProperty("--scene-focus", Math.sin(progress * Math.PI).toFixed(4));
      }

      for (const pin of pins) {
        const rect = pin.getBoundingClientRect();
        const range = Math.max(1, rect.height - vh);
        pin.style.setProperty("--pin-p", clamp01(-rect.top / range).toFixed(4));
      }

      for (const scene of spotScenes) {
        const rect = scene.getBoundingClientRect();
        const progress = clamp01((vh - rect.top) / Math.max(1, vh + rect.height));
        const [x, y] = spotlightPoint(scene.dataset.spot ?? "", progress);
        scene.style.setProperty("--spot-x", `${x.toFixed(2)}%`);
        scene.style.setProperty("--spot-y", `${y.toFixed(2)}%`);
      }

      for (const layer of layers) {
        const rect = layer.getBoundingClientRect();
        const center = rect.top + rect.height / 2 - vh / 2;
        const speed = Number(layer.dataset.parallax ?? "0.12");
        layer.style.setProperty("--parallax-y", `${(-center * speed).toFixed(2)}px`);
      }

      for (const track of tracks) {
        const pin = track.closest<HTMLElement>("[data-pin-scene]");
        const view = track.closest<HTMLElement>("[data-hscroll-view]") ?? track.parentElement;
        const progress = Number(pin?.style.getPropertyValue("--pin-p") ?? "0") || 0;
        const distance = Math.max(
          0,
          track.offsetWidth - (view?.clientWidth ?? vh) + runwayPadding,
        );
        track.style.setProperty("--track-x", `${(-distance * progress).toFixed(2)}px`);
      }
    };

    const schedule = () => {
      if (frame) return;
      frame = window.requestAnimationFrame(write);
    };

    measureRunwayPadding();
    write();
    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    const observer = new ResizeObserver(() => {
      measureRunwayPadding();
      schedule();
    });
    observer.observe(root);

    return () => {
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      observer.disconnect();
      if (frame) window.cancelAnimationFrame(frame);
    };
  }, []);
}
