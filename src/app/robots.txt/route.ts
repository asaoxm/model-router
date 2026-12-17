import { isSearchIndexingAllowed, STRICT_NOINDEX_DIRECTIVE } from "@/lib/site-visibility";

export const dynamic = "force-dynamic";

export function GET() {
  const allowed = isSearchIndexingAllowed();
  const body = allowed
    ? [
        "User-agent: *",
        "Allow: /",
        "Disallow: /api/",
        "Disallow: /admin/",
        "Disallow: /dashboard/",
        "Disallow: /control",
        "",
      ].join("\n")
    : [
        "# Strict no-indexing policy while operated as a personal project.",
        "# Toggle ALLOW_SEARCH_INDEXING=true (or DEFAULT_ALLOW_INDEXING in src/lib/site-visibility.ts) to allow indexing later.",
        "User-agent: *",
        "Disallow: /",
        "",
        "User-agent: Googlebot",
        "Disallow: /",
        "",
        "User-agent: Bingbot",
        "Disallow: /",
        "",
        "User-agent: DuckDuckBot",
        "Disallow: /",
        "",
        "User-agent: GPTBot",
        "Disallow: /",
        "",
        "User-agent: ChatGPT-User",
        "Disallow: /",
        "",
        "User-agent: OAI-SearchBot",
        "Disallow: /",
        "",
        "User-agent: ClaudeBot",
        "Disallow: /",
        "",
        "User-agent: Anthropic-ai",
        "Disallow: /",
        "",
        "User-agent: Google-Extended",
        "Disallow: /",
        "",
        "User-agent: PerplexityBot",
        "Disallow: /",
        "",
        "User-agent: CCBot",
        "Disallow: /",
        "",
      ].join("\n");

  return new Response(body, {
    status: 200,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "public, max-age=300",
      "X-Robots-Tag": allowed ? "index, follow" : STRICT_NOINDEX_DIRECTIVE,
    },
  });
}
