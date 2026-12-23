import path from "node:path";
import type { NextConfig } from "next";
import { isSearchIndexingAllowed, STRICT_NOINDEX_DIRECTIVE } from "./src/lib/site-visibility";

const robotsHeaderValue = isSearchIndexingAllowed()
  ? "index, follow"
  : STRICT_NOINDEX_DIRECTIVE;

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  turbopack: { root: path.resolve(".") },
  // The catalog and policy are read at runtime with env-overridable paths, so
  // they cannot be traced statically. List them for standalone deployments.
  outputFileTracingIncludes: {
    "/**": [
      "./catalog/snapshot.json",
      "./routing.config.yaml",
      "./catalog/research/index.json",
      "./catalog/research/routing-catalog.json",
      "./catalog/research/router-model.json",
      "./catalog/research/router-value.v1.json",
    ],
  },
  // Playwright and curl use 127.0.0.1; allow the dev server to serve HMR there.
  allowedDevOrigins: ["127.0.0.1", "localhost"],
  experimental: {
    // Record this app as security-upgrade driven for `next upgrade`.
    agentUpgrade: "security",
    optimizePackageImports: [
      "@radix-ui/react-dialog",
      "@radix-ui/react-dropdown-menu",
      "@radix-ui/react-popover",
      "@radix-ui/react-tabs",
      "@tanstack/react-virtual",
    ],
  },
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
          { key: "Strict-Transport-Security", value: "max-age=63072000" },
          { key: "X-Robots-Tag", value: robotsHeaderValue },
        ],
      },
    ];
  },
};

export default nextConfig;
