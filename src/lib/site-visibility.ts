/**
 * Single switch controlling search engine discoverability across robots.txt,
 * HTML <meta name="robots">, and X-Robots-Tag headers.
 *
 * To allow search engines later: set `ALLOW_SEARCH_INDEXING=true` in your
 * runtime environment / wrangler.jsonc, or flip `DEFAULT_ALLOW_INDEXING` here.
 */
const DEFAULT_ALLOW_INDEXING = false;

export const SITE_ORIGIN = "https://router.000577.xyz";
export const FEEDBACK_EMAIL = "feedback@000577.xyz";

export function isSearchIndexingAllowed(): boolean {
  const override = process.env.ALLOW_SEARCH_INDEXING ?? process.env.NEXT_PUBLIC_ALLOW_INDEXING;
  if (override === "true" || override === "1") return true;
  if (override === "false" || override === "0") return false;
  return DEFAULT_ALLOW_INDEXING;
}

export const STRICT_NOINDEX_DIRECTIVE =
  "noindex, nofollow, noarchive, nosnippet, noimageindex";
