"use client";

import { useSyncExternalStore } from "react";
import { greeting } from "@/lib/utils/format";

let cachedMinute = -1;
let cachedGreeting = "Hello";

function snapshot(): string {
  const minute = Math.floor(Date.now() / 60_000);
  if (minute !== cachedMinute) {
    cachedMinute = minute;
    cachedGreeting = greeting();
  }
  return cachedGreeting;
}

function subscribe(callback: () => void) {
  const timer = window.setInterval(callback, 30_000);
  return () => window.clearInterval(timer);
}

/** Reads the clock outside render, so hydration never mismatches. */
export function useGreeting(): string {
  return useSyncExternalStore(subscribe, snapshot, () => "Hello");
}
