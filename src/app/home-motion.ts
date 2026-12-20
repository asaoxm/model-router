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
    let lastTimestamp = 0;
    let initialized = false;
    let runwayPadding = 0;
    let lastScrollY = window.scrollY;
    const views = tracks
      .map((track) => track.closest<HTMLElement>("[data-hscroll-view]"))
      .filter((view): view is HTMLElement => view !== null);
    const trackState = new WeakMap<
      HTMLElement,
      {
        currentP: number;
        currentX: number;
        highWaterEntry: number;
        highWaterAnim: number;
        manualP: number | null;
        lastDistance: number;
        cards: HTMLElement[];
      }
    >();
    for (const track of tracks) {
      const cards = Array.from(track.querySelectorAll<HTMLElement>(".model-card"));
      trackState.set(track, {
        currentP: 0,
        currentX: 0,
        highWaterEntry: 0,
        highWaterAnim: 0,
        manualP: null,
        lastDistance: 1,
        cards,
      });
    }

    const measureRunwayPadding = () => {
      const view = views[0];
      if (!view) return;
      const style = window.getComputedStyle(view);
      runwayPadding =
        (Number.parseFloat(style.paddingLeft) || 0) +
        (Number.parseFloat(style.paddingRight) || 0);
    };

    const writeCardVariables = (
      card: HTMLElement,
      focus: number,
      liftPx: number,
      minScale: number,
      minAlpha: number,
    ) => {
      const y = (1 - focus) * liftPx;
      const scale = minScale + focus * (1.01 - minScale);
      const alpha = minAlpha + focus * (1 - minAlpha);
      card.style.setProperty("--card-y", `${y.toFixed(2)}px`);
      card.style.setProperty("--card-scale", scale.toFixed(4));
      card.style.setProperty("--card-alpha", alpha.toFixed(4));
      card.style.setProperty("--card-focus", focus.toFixed(4));
    };

    const write = (timestamp = 0) => {
      frame = 0;
      const dt = lastTimestamp && timestamp > lastTimestamp ? Math.min(0.05, (timestamp - lastTimestamp) / 1000) : 0.016;
      lastTimestamp = timestamp;
      const damp = initialized ? 1 - Math.exp(-dt * 12) : 1;

      const vh = window.innerHeight || 1;
      const vw = window.innerWidth || 1;
      const isCompact = vw <= 900;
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

      for (const spotScene of spotScenes) {
        const rect = spotScene.getBoundingClientRect();
        const progress = clamp01((vh - rect.top) / Math.max(1, vh + rect.height));
        const [x, y] = spotlightPoint(spotScene.dataset.spot ?? "", progress);
        spotScene.style.setProperty("--spot-x", `${x.toFixed(2)}%`);
        spotScene.style.setProperty("--spot-y", `${y.toFixed(2)}%`);
      }

      for (const layer of layers) {
        const rect = layer.getBoundingClientRect();
        const center = rect.top + rect.height / 2 - vh / 2;
        const speed = Number(layer.dataset.parallax ?? "0.12");
        layer.style.setProperty("--parallax-y", `${(-center * speed).toFixed(2)}px`);
      }

      const scrollY = window.scrollY;
      const scrollingDown = scrollY > lastScrollY + 1;
      lastScrollY = scrollY;
      let needsAnotherFrame = false;

      // Pins without a card runway only need their progress, on every width.
      for (const pin of pins) {
        if (pin.querySelector("[data-hscroll]")) continue;
        const rect = pin.getBoundingClientRect();
        const range = Math.max(1, rect.height - vh);
        pin.style.setProperty("--pin-p", clamp01(-rect.top / range / 0.9).toFixed(4));
      }

      if (isCompact) {
        for (const track of tracks) {
          track.style.removeProperty("--track-x");
          const view = track.closest<HTMLElement>("[data-hscroll-view]");
          const pin = track.closest<HTMLElement>("[data-pin-scene]");
          const state = trackState.get(track);
          if (!view || !state) continue;

          if (pin) {
            const pinRect = pin.getBoundingClientRect();
            const entryP = clamp01((vh * 0.85 - pinRect.top) / (vh * 0.55));
            state.highWaterEntry = Math.max(state.highWaterEntry, entryP);
            const enterX = (1 - state.highWaterEntry) * Math.min(80, vw * 0.2);
            track.style.setProperty("--mobile-enter-x", `${enterX.toFixed(2)}px`);
          }

          const maxScroll = Math.max(1, view.scrollWidth - view.clientWidth);
          const progress = clamp01(view.scrollLeft / maxScroll);
          if (pin) pin.style.setProperty("--pin-p", progress.toFixed(4));

          const viewRect = view.getBoundingClientRect();
          const viewCenter = viewRect.left + viewRect.width / 2;
          const halfSpan = Math.max(1, viewRect.width * 0.56);
          const focuses = state.cards.map((card) => {
            const rect = card.getBoundingClientRect();
            const cardCenter = rect.left + rect.width / 2;
            return clamp01(1 - Math.abs(cardCenter - viewCenter) / halfSpan);
          });
          state.cards.forEach((card, index) => {
            writeCardVariables(card, focuses[index] ?? 0, 10, 0.96, 0.82);
          });
        }
      } else {
        for (const pin of pins) {
          const track = pin.querySelector<HTMLElement>("[data-hscroll]");
          const rect = pin.getBoundingClientRect();
          const range = Math.max(1, rect.height - vh);
          const entryP = clamp01((vh * 0.72 - rect.top) / (vh * 0.72));
          const rawScrollP = clamp01(-rect.top / range);
          // Complete the entire right-to-left runway glide by 90% section progress.
          const forwardP = clamp01(rawScrollP / 0.9);

          if (!track) continue;

          const state = trackState.get(track);
          const view = track.closest<HTMLElement>("[data-hscroll-view]") ?? track.parentElement;
          const viewWidth = view?.clientWidth ?? vh;
          const distance = Math.max(0, track.offsetWidth - viewWidth + runwayPadding);

          if (!state) {
            pin.style.setProperty("--pin-p", forwardP.toFixed(4));
            track.style.setProperty("--track-x", `${(-distance * forwardP).toFixed(2)}px`);
            continue;
          }

          state.lastDistance = distance;
          state.highWaterEntry = Math.max(state.highWaterEntry, entryP);
          if (scrollingDown && forwardP > state.highWaterAnim + 0.002) {
            state.manualP = null;
          }
          if (forwardP > state.highWaterAnim) {
            state.highWaterAnim = forwardP;
          }

          const activeEntry = state.manualP !== null ? 1 : state.highWaterEntry;
          const activeProgress = state.manualP ?? state.highWaterAnim;
          const enterOffset = Math.min(420, Math.round(viewWidth * 0.34));
          const targetX = enterOffset * (1 - activeEntry) - distance * activeProgress;

          state.currentP += (activeProgress - state.currentP) * damp;
          state.currentX += (targetX - state.currentX) * damp;

          if (
            Math.abs(activeProgress - state.currentP) >= 0.0004 ||
            Math.abs(targetX - state.currentX) >= 0.25
          ) {
            needsAnotherFrame = true;
          } else {
            state.currentP = activeProgress;
            state.currentX = targetX;
          }

          pin.style.setProperty("--pin-p", state.currentP.toFixed(4));
          track.style.setProperty("--track-x", `${state.currentX.toFixed(2)}px`);

          const viewCenter = viewWidth / 2;
          const halfSpan = Math.max(1, viewWidth * 0.52);
          const leadPad = runwayPadding / 2;
          for (const card of state.cards) {
            const cardCenter = leadPad + card.offsetLeft + card.offsetWidth / 2 + state.currentX;
            const focus = clamp01(1 - Math.abs(cardCenter - viewCenter) / halfSpan);
            writeCardVariables(card, focus, 16, 0.95, 0.76);
          }
        }
      }

      initialized = true;
      if (needsAnotherFrame) {
        frame = window.requestAnimationFrame(write);
      }
    };

    const schedule = () => {
      if (frame) return;
      frame = window.requestAnimationFrame(write);
    };

    const cleanups: Array<() => void> = [];
    for (const pin of pins) {
      const onSeek = (event: Event) => {
        const track = pin.querySelector<HTMLElement>("[data-hscroll]");
        const state = track ? trackState.get(track) : null;
        const idx = (event as CustomEvent<{ index: number }>).detail?.index;
        if (!state || typeof idx !== "number" || state.cards.length <= 1) return;
        state.manualP = clamp01(idx / (state.cards.length - 1));
        state.highWaterEntry = 1;
        schedule();
      };
      pin.addEventListener("flagship:seek", onSeek);
      cleanups.push(() => pin.removeEventListener("flagship:seek", onSeek));
    }

    for (const view of views) {
      let dragging = false;
      let moved = false;
      let suppressClick = false;
      let startX = 0;
      let startTrackX = 0;

      const onPointerDown = (event: PointerEvent) => {
        if (window.innerWidth <= 900 || event.button !== 0) return;
        const track = view.querySelector<HTMLElement>("[data-hscroll]");
        const state = track ? trackState.get(track) : null;
        if (!state) return;
        dragging = true;
        moved = false;
        startX = event.clientX;
        startTrackX = state.currentX;
      };

      const onPointerMove = (event: PointerEvent) => {
        if (!dragging) return;
        const dx = event.clientX - startX;
        if (!moved && Math.abs(dx) > 6) {
          moved = true;
          view.dataset.dragging = "true";
        }
        if (!moved) return;
        const track = view.querySelector<HTMLElement>("[data-hscroll]");
        const state = track ? trackState.get(track) : null;
        if (!state) return;
        const nextX = startTrackX + dx;
        state.manualP = clamp01(-nextX / Math.max(1, state.lastDistance));
        state.highWaterEntry = 1;
        schedule();
      };

      const onPointerUp = () => {
        if (!dragging) return;
        dragging = false;
        delete view.dataset.dragging;
        if (moved) {
          suppressClick = true;
          window.setTimeout(() => {
            suppressClick = false;
          }, 0);
        }
      };

      const onClickCapture = (event: MouseEvent) => {
        if (!suppressClick) return;
        event.preventDefault();
        event.stopPropagation();
        suppressClick = false;
      };

      view.addEventListener("scroll", schedule, { passive: true });
      view.addEventListener("pointerdown", onPointerDown);
      view.addEventListener("click", onClickCapture, true);
      window.addEventListener("pointermove", onPointerMove);
      window.addEventListener("pointerup", onPointerUp);
      window.addEventListener("pointercancel", onPointerUp);
      cleanups.push(() => {
        view.removeEventListener("scroll", schedule);
        view.removeEventListener("pointerdown", onPointerDown);
        view.removeEventListener("click", onClickCapture, true);
        window.removeEventListener("pointermove", onPointerMove);
        window.removeEventListener("pointerup", onPointerUp);
        window.removeEventListener("pointercancel", onPointerUp);
      });
    }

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
      for (const cleanup of cleanups) cleanup();
      observer.disconnect();
      if (frame) window.cancelAnimationFrame(frame);
    };
  }, []);
}
