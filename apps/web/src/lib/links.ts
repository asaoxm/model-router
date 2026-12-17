/** Optional Vite env, also readable when the module is prerendered by tsx. */
const env = (import.meta as ImportMeta & { env?: Record<string, string | undefined> }).env;

/** The console is a separate app; the landing page only links to it. */
export const CONSOLE_URL = (env?.VITE_CONSOLE_URL ?? "http://localhost:3000").replace(/\/$/, "");
/** The console's sign-in page. */
export const LOGIN_URL = `${CONSOLE_URL}/control`;
