"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, type ReactNode } from "react";
import { DEFAULT_SEED, seedById, type Seed, type SeedId } from "@/lib/m3/seeds";
import { useLocalSetting } from "@/lib/hooks/use-local-setting";
import { useMediaQuery } from "@/lib/hooks/use-media-query";

export type ThemeMode = "system" | "light" | "dark";
export type ResolvedMode = "light" | "dark";

interface ThemeState {
  mode: ThemeMode;
  resolvedMode: ResolvedMode;
  seed: Seed;
  hydrated: boolean;
  setMode: (mode: ThemeMode) => void;
  setSeed: (id: SeedId) => void;
}

interface PersistedTheme {
  mode: ThemeMode;
  seed: SeedId;
}

const ThemeContext = createContext<ThemeState | null>(null);

const STYLE_ID = "m3-theme";

export function ThemeProvider({ children }: { children: ReactNode }) {
  const systemMode: ResolvedMode = useMediaQuery("(prefers-color-scheme: dark)") ? "dark" : "light";
  const { value, setValue, hydrated } = useLocalSetting<PersistedTheme>("mr.theme", {
    mode: "system",
    seed: DEFAULT_SEED.id,
  });

  const seed = useMemo(() => seedById(value.seed), [value.seed]);
  const resolvedMode: ResolvedMode = value.mode === "system" ? systemMode : value.mode;

  // Generate tokens for both modes whenever the seed changes, then keep the
  // stylesheet in storage so the pre-paint script can reuse it. The color
  // generator is loaded on demand: the default seed is served as static CSS.
  useEffect(() => {
    let cancelled = false;
    void import("@/lib/m3/tokens").then(({ themeCss }) => {
      if (cancelled) return;
      const css = themeCss(seed.hex);
      let el = document.getElementById(STYLE_ID) as HTMLStyleElement | null;
      if (!el) {
        el = document.createElement("style");
        el.id = STYLE_ID;
        document.head.appendChild(el);
      }
      el.textContent = css;
      try {
        window.localStorage.setItem("mr.theme.css", css);
      } catch {
        // ignore
      }
    });
    return () => {
      cancelled = true;
    };
  }, [seed.hex]);

  useEffect(() => {
    const root = document.documentElement;
    root.classList.toggle("dark", resolvedMode === "dark");
    root.dataset.themeMode = value.mode;
    root.dataset.seed = seed.id;
  }, [resolvedMode, seed.id, value.mode]);

  const setMode = useCallback(
    (mode: ThemeMode) => setValue((prev) => ({ ...prev, mode })),
    [setValue],
  );
  const setSeed = useCallback(
    (id: SeedId) => setValue((prev) => ({ ...prev, seed: id })),
    [setValue],
  );

  const state = useMemo<ThemeState>(
    () => ({ mode: value.mode, resolvedMode, seed, hydrated, setMode, setSeed }),
    [value.mode, resolvedMode, seed, hydrated, setMode, setSeed],
  );

  return <ThemeContext.Provider value={state}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeState {
  const ctx = useContext(ThemeContext);
  if (!ctx) throw new Error("useTheme must be used inside <ThemeProvider>");
  return ctx;
}
