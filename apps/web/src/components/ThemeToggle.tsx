import { useSyncExternalStore } from "react";
import { Icon } from "./Icon";
import { applyTheme, prefersReducedMotion, storeTheme } from "../lib/theme";

/**
 * The document element is the source of truth: the inline bootstrap in
 * index.html sets the class before paint, and this subscribes to it. Reading it
 * during hydration would mismatch the server, so the server snapshot is
 * "light" and the client corrects on the first store update.
 */
function subscribe(onChange: () => void): () => void {
  const query = window.matchMedia("(prefers-color-scheme: dark)");
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
  query.addEventListener("change", onChange);
  return () => {
    observer.disconnect();
    query.removeEventListener("change", onChange);
  };
}

function appliedDark(): boolean {
  const root = document.documentElement;
  if (root.classList.contains("dark")) return true;
  if (root.classList.contains("light")) return false;
  return window.matchMedia("(prefers-color-scheme: dark)").matches;
}

export function ThemeToggle() {
  const dark = useSyncExternalStore(subscribe, appliedDark, () => false);

  function toggle() {
    const next = dark ? "light" : "dark";
    const commit = () => {
      storeTheme(next);
      applyTheme(next);
    };

    if (!prefersReducedMotion() && typeof document.startViewTransition === "function") {
      document.startViewTransition(commit);
    } else {
      commit();
    }
  }

  return (
    <button
      type="button"
      className="theme-toggle"
      aria-label="Switch color theme"
      aria-pressed={dark}
      onClick={toggle}
    >
      <Icon name={dark ? "sun" : "moon"} size={20} />
    </button>
  );
}
