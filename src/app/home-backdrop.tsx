"use client";

import { useEffect, useRef } from "react";

/**
 * Fixed WebGL layer behind the whole homepage. three.js loads only after the
 * page is idle, so it never delays the first paint. Readers who prefer reduced
 * motion, and browsers without WebGL, keep the CSS background instead.
 */
export function HomeBackdrop() {
  const host = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches) return;

    let disposed = false;
    let unmount: () => void = () => {};
    const load = () => {
      void import("./home-backdrop-scene")
        .then(({ mountBackdrop }) => {
          if (!disposed) unmount = mountBackdrop(el);
        })
        .catch(() => {
          // The CSS background stays; the page works without the effect.
        });
    };

    const idle = window.requestIdleCallback?.(load, { timeout: 1200 });
    const timer = idle === undefined ? window.setTimeout(load, 250) : undefined;

    return () => {
      disposed = true;
      if (idle !== undefined) window.cancelIdleCallback?.(idle);
      if (timer !== undefined) window.clearTimeout(timer);
      unmount();
    };
  }, []);

  return <div ref={host} className="home-backdrop" aria-hidden="true" />;
}
