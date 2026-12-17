"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Icon } from "@/components/ui/icon";

const SHOW_SCROLL_Y = 320;
const IDLE_HIDE_MS = 3000;
const BASE_BOTTOM_PX = 24;
const FOOTER_CLEARANCE_PX = 16;

export function HomeBackToTop() {
  const [visible, setVisible] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const hideTimerRef = useRef<number | null>(null);
  const pinnedRef = useRef(false);
  const rafRef = useRef(0);

  const clearHideTimer = useCallback(() => {
    if (hideTimerRef.current !== null) {
      window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
  }, []);

  const scheduleHide = useCallback(() => {
    clearHideTimer();
    if (pinnedRef.current) return;
    hideTimerRef.current = window.setTimeout(() => {
      setVisible(false);
      hideTimerRef.current = null;
    }, IDLE_HIDE_MS);
  }, [clearHideTimer]);

  const syncLiftAboveFooter = useCallback(() => {
    const button = buttonRef.current;
    if (!button) return;
    const footer = document.querySelector<HTMLElement>(".marketing-footer");
    const inViewFooter = footer
      ? Math.max(0, window.innerHeight - footer.getBoundingClientRect().top)
      : 0;
    const lift = Math.max(
      0,
      inViewFooter + FOOTER_CLEARANCE_PX - BASE_BOTTOM_PX,
    );
    button.style.setProperty("--goto-top-lift", `${lift.toFixed(1)}px`);
  }, []);

  useEffect(() => {
    const handleScroll = () => {
      if (rafRef.current === 0) {
        rafRef.current = window.requestAnimationFrame(() => {
          rafRef.current = 0;
          syncLiftAboveFooter();
        });
      }

      if (window.scrollY > SHOW_SCROLL_Y) {
        setVisible(true);
        scheduleHide();
      } else {
        clearHideTimer();
        setVisible(false);
      }
    };

    const handleResize = () => syncLiftAboveFooter();

    syncLiftAboveFooter();
    window.addEventListener("scroll", handleScroll, { passive: true });
    window.addEventListener("resize", handleResize, { passive: true });

    return () => {
      window.removeEventListener("scroll", handleScroll);
      window.removeEventListener("resize", handleResize);
      if (rafRef.current !== 0) window.cancelAnimationFrame(rafRef.current);
      clearHideTimer();
    };
  }, [clearHideTimer, scheduleHide, syncLiftAboveFooter]);

  const handleClick = () => {
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    window.scrollTo({ top: 0, behavior: reduced ? "auto" : "smooth" });
  };

  return (
    <button
      ref={buttonRef}
      type="button"
      className="home-goto-top"
      data-visible={visible ? "true" : "false"}
      aria-label="Go to top"
      aria-hidden={!visible}
      tabIndex={visible ? 0 : -1}
      onClick={handleClick}
      onPointerEnter={() => {
        pinnedRef.current = true;
        clearHideTimer();
      }}
      onPointerLeave={() => {
        pinnedRef.current = false;
        if (visible && window.scrollY > SHOW_SCROLL_Y) {
          scheduleHide();
        }
      }}
      onFocus={() => {
        pinnedRef.current = true;
        clearHideTimer();
      }}
      onBlur={() => {
        pinnedRef.current = false;
        if (visible && window.scrollY > SHOW_SCROLL_Y) {
          scheduleHide();
        }
      }}
    >
      <Icon name="arrow_upward" size={16} />
      <span>Top</span>
    </button>
  );
}
