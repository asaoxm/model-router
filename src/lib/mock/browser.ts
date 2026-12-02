import { setupWorker } from "msw/browser";
import { handlers } from "./handlers";

export const worker = setupWorker(...handlers);

let started: Promise<unknown> | null = null;

/** Start the in-browser Admin API. Safe to call twice during Fast Refresh. */
export function startMocks() {
  if (typeof window === "undefined") return Promise.resolve();
  if (!started) {
    started = worker.start({
      onUnhandledFrame: "bypass",
      quiet: true,
      serviceWorker: { url: "/mockServiceWorker.js" },
    });
  }
  return started;
}
