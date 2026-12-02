"use client";

import { useCallback, useMemo, useState, useSyncExternalStore } from "react";

/**
 * One small hook for all purely local UI state (theme, column picks, chat).
 * Backed by useSyncExternalStore so the first client render matches the server
 * and storage failures never crash a screen.
 */

const MISSING = "\u0000mr-missing";
const listeners = new Map<string, Set<() => void>>();

function emit(key: string) {
  listeners.get(key)?.forEach((listener) => listener());
}

function subscribeTo(key: string, callback: () => void) {
  let set = listeners.get(key);
  if (!set) {
    set = new Set();
    listeners.set(key, set);
  }
  set.add(callback);
  const onStorage = (event: StorageEvent) => {
    if (event.key === key) callback();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    set?.delete(callback);
    window.removeEventListener("storage", onStorage);
  };
}

function readSnapshot(key: string): string | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage.getItem(key) ?? MISSING;
  } catch {
    return MISSING;
  }
}

const serverSnapshot = () => null;

export function useLocalSetting<T>(key: string, initial: T) {
  const subscribe = useCallback((callback: () => void) => subscribeTo(key, callback), [key]);
  const snapshot = useCallback(() => readSnapshot(key), [key]);
  const raw = useSyncExternalStore(subscribe, snapshot, serverSnapshot);
  // Captured once: callers routinely pass an object literal as the default.
  const [fallback] = useState(initial);

  const value = useMemo(() => {
    if (raw === null || raw === MISSING) return fallback;
    try {
      return JSON.parse(raw) as T;
    } catch {
      return fallback;
    }
  }, [raw, fallback]);

  const setValue = useCallback(
    (next: T | ((prev: T) => T)) => {
      let previous = fallback;
      try {
        const stored = window.localStorage.getItem(key);
        if (stored !== null) previous = JSON.parse(stored) as T;
      } catch {
        // keep the fallback
      }
      const resolved = next instanceof Function ? next(previous) : next;
      try {
        window.localStorage.setItem(key, JSON.stringify(resolved));
      } catch {
        // Ignore quota / privacy-mode failures; the in-memory value still works.
      }
      emit(key);
    },
    [fallback, key],
  );

  const remove = useCallback(() => {
    try {
      window.localStorage.removeItem(key);
    } catch {
      // ignore
    }
    emit(key);
  }, [key]);

  return { value, setValue, hydrated: raw !== null, remove };
}
