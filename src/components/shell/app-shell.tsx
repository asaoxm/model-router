"use client";

import { usePathname, useRouter } from "next/navigation";
import dynamic from "next/dynamic";
import { useEffect, useState, type ReactNode } from "react";
import { useSession } from "@/lib/api/queries";
import { loginHref } from "@/lib/auth/session";
import { useIsMember } from "@/lib/auth/role";
import { getAccessToken } from "@/lib/auth/token-store";
import { cn } from "@/lib/utils/cn";
import { NavigationBar } from "./navigation-bar";
import { NavigationRail } from "./navigation-rail";
import { OfflineBanner } from "./offline-banner";
import { TopAppBar } from "./top-app-bar";

// The palette is a shortcut, not part of the first paint.
const CommandPalette = dynamic(() => import("./command-palette").then((mod) => mod.CommandPalette), {
  ssr: false,
});

export function AppShell({ children }: { children: ReactNode }) {
  const pathname = usePathname() ?? "/";
  const router = useRouter();
  const session = useSession();
  const [searchOpen, setSearchOpen] = useState(false);

  const bare = pathname === "/control";
  // First-run setup hides the navigation chrome around it.
  // A member has the guide on Home and nothing else.
  const member = useIsMember();
  const lost = member && !bare && pathname !== "/dashboard";
  const focused = member || pathname.startsWith("/dashboard/welcome");
  const needsLogin = Boolean(
    session.data?.authRequired && !session.data.authenticated && !getAccessToken() && !bare,
  );

  useEffect(() => {
    if (!needsLogin) return;
    // Keep the current URL so sign-in can return here.
    router.replace(loginHref(pathname, window.location.search));
  }, [needsLogin, pathname, router]);

  useEffect(() => {
    if (lost) router.replace("/dashboard");
  }, [lost, router]);

  useEffect(() => {
    if (member) return;
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const typing =
        target?.tagName === "INPUT" || target?.tagName === "TEXTAREA" || target?.isContentEditable === true;
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setSearchOpen((open) => !open);
      } else if (event.key === "/" && !typing) {
        event.preventDefault();
        setSearchOpen(true);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [member]);

  if (bare) {
    return <main className="min-h-dvh">{children}</main>;
  }

  if (needsLogin) {
    return (
      <div className="flex min-h-dvh items-center justify-center" aria-busy="true">
        <p className="type-body-medium text-on-surface-variant">Taking you to sign in…</p>
      </div>
    );
  }

  return (
    <div className="min-h-dvh overflow-x-clip bg-surface">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[100] focus:rounded-pill focus:bg-primary focus:px-4 focus:py-2 focus:text-on-primary"
      >
        Skip to content
      </a>
      {!focused ? <NavigationRail /> : null}
      <TopAppBar member={member} onOpenSearch={() => setSearchOpen(true)} />
      <OfflineBanner />
      <main id="main" className={cn("min-w-0 pb-24 nav:pb-10", !focused && "nav:pl-20")}>
        <div className="mx-auto w-full min-w-0 max-w-[1120px] page-gutter py-5 md:py-7">{lost ? null : children}</div>
      </main>
      {!focused ? <NavigationBar /> : null}
      {searchOpen && !member ? (
        <CommandPalette open={searchOpen} onOpenChange={setSearchOpen} />
      ) : null}
    </div>
  );
}
