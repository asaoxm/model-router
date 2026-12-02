import next from "eslint-config-next";

const config = [
  ...next,
  {
    ignores: [
      ".next/**",
      ".open-next/**",
      ".wrangler/**",
      "node_modules/**",
      "coverage/**",
      "playwright-report/**",
      "test-results/**",
      "public/mockServiceWorker.js",
      "apps/web/dist/**",
      "apps/web/src/generated/**",
      "training/data/exports/**",
    ],
  },
  {
    rules: {
      "@next/next/no-img-element": "off",
    },
  },
  {
    // The landing page is a separate app. It may not reach into the console, so
    // the two builds stay independent and the console freeze cannot be dodged
    // by importing its files from apps/web.
    files: ["apps/web/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["@/*"],
              message: "apps/web is self-contained; import from apps/web, not the console's @/ alias.",
            },
            {
              group: ["../../src/*", "../../../src/*", "../../../../src/*", "../../../../../src/*"],
              message: "apps/web is self-contained; import from apps/web, not from the console's src/.",
            },
          ],
        },
      ],
    },
  },
  {
    // Portable backend packages must not reach for runtime-specific modules.
    files: ["server/**/*.ts"],
    ignores: ["server/**/*.test.ts", "server/runtime.ts", "server/**/local/**"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["node:*", "cloudflare:*"],
              message: "Portable backend code uses Web-standard APIs only. Put runtime code in server/runtime.ts or a *.local.ts file.",
            },
          ],
        },
      ],
    },
  },
];

export default config;
