"use client";

import { useCallback, useSyncExternalStore } from "react";

export function useMediaQuery(query: string): boolean {
  const subscribe = useCallback(
    (callback: () => void) => {
      const mql = window.matchMedia(query);
      mql.addEventListener("change", callback);
      return () => mql.removeEventListener("change", callback);
    },
    [query],
  );
  const getSnapshot = useCallback(() => window.matchMedia(query).matches, [query]);
  return useSyncExternalStore(subscribe, getSnapshot, () => false);
}

/** Window size classes from the design language. */
export function useWindowSizeClass() {
  const isExpanded = useMediaQuery("(min-width: 840px)");
  const isMedium = useMediaQuery("(min-width: 600px)");
  return isExpanded ? "expanded" : isMedium ? "medium" : "compact";
}
