import type { Metadata, Viewport } from "next";
import "./globals.css";
import { Providers } from "@/components/providers";
import { AppShell } from "@/components/shell/app-shell";
import { DEFAULT_SEED } from "@/lib/m3/seeds";
import { isSearchIndexingAllowed } from "@/lib/site-visibility";
import { themeCss } from "@/lib/m3/tokens";
import { ThemeScript } from "@/lib/theme/theme-script";

const defaultTokens = themeCss(DEFAULT_SEED.hex);
const allowIndexing = isSearchIndexingAllowed();

export const metadata: Metadata = {
  title: { default: "Adaptive ModelPilot", template: "%s · Adaptive ModelPilot" },
  description: "A calm console for the Adaptive ModelPilot gateway: models, routing, and activity in one place.",
  applicationName: "Adaptive ModelPilot",
  robots: allowIndexing
    ? { index: true, follow: true }
    : {
        index: false,
        follow: false,
        nocache: true,
        noarchive: true,
        nosnippet: true,
        googleBot: {
          index: false,
          follow: false,
          noimageindex: true,
          "max-snippet": 0,
        },
      },
  icons: {
    icon: [{ url: "/favicon.svg", type: "image/svg+xml" }],
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f9f9ff" },
    { media: "(prefers-color-scheme: dark)", color: "#111318" },
  ],
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <style id="m3-default" dangerouslySetInnerHTML={{ __html: defaultTokens }} />
        <ThemeScript />
      </head>
      <body>
        <Providers>
          {children}
        </Providers>
      </body>
    </html>
  );
}
