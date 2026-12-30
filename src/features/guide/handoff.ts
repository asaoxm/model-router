/** Passes a finished prompt from the guide to the Playground composer, in this tab only. */
const KEY = "mr.guide.handoff";

export function saveHandoff(prompt: string): void {
  try { window.sessionStorage.setItem(KEY, prompt); } catch { /* The composer opens empty. */ }
}

export function readHandoff(): string {
  if (typeof window === "undefined") return "";
  try { return window.sessionStorage.getItem(KEY) ?? ""; } catch { return ""; }
}

export function clearHandoff(): void {
  try { window.sessionStorage.removeItem(KEY); } catch { /* Nothing was saved. */ }
}
