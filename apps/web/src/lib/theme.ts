export type ThemeMode = "system" | "light" | "dark";

/** Matches the key the inline bootstrap script in index.html reads. */
export const THEME_KEY = "mr.web.theme";

export function readStoredTheme(): ThemeMode {
  try {
    const value = window.localStorage.getItem(THEME_KEY);
    return value === "light" || value === "dark" ? value : "system";
  } catch {
    return "system";
  }
}

export function storeTheme(mode: ThemeMode): void {
  try {
    if (mode === "system") window.localStorage.removeItem(THEME_KEY);
    else window.localStorage.setItem(THEME_KEY, mode);
  } catch {
    // Private mode or blocked storage: the toggle still works for this page.
  }
}

export function systemPrefersDark(): boolean {
  return typeof window !== "undefined" && window.matchMedia("(prefers-color-scheme: dark)").matches;
}

export function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export function resolveDark(mode: ThemeMode): boolean {
  return mode === "dark" || (mode === "system" && systemPrefersDark());
}

/**
 * `system` deliberately sets no class: the generated stylesheet answers with a
 * `prefers-color-scheme` media query, so the page follows the OS live. An
 * explicit choice adds `.light` or `.dark`, and `.light` exists to beat that
 * media query.
 */
export function applyTheme(mode: ThemeMode): void {
  const root = document.documentElement;
  root.classList.toggle("dark", mode === "dark");
  root.classList.toggle("light", mode === "light");
  root.dataset.theme = mode;
}
