export interface NavItem {
  href: string;
  label: string;
  icon: string;
  filledIcon: string;
}

/**
 * Five destinations. Activity is a tab on Home; everything else lives in
 * Settings. Benchmarks takes the fifth slot (frontend plan amendment A2).
 */
export const NAV_ITEMS: NavItem[] = [
  { href: "/dashboard", label: "Home", icon: "home", filledIcon: "home" },
  { href: "/dashboard/playground", label: "Playground", icon: "chat_bubble", filledIcon: "chat_bubble" },
  { href: "/dashboard/models", label: "Models", icon: "grid_view", filledIcon: "grid_view" },
  { href: "/dashboard/routing", label: "Routing", icon: "route", filledIcon: "route" },
  { href: "/dashboard/benchmarks", label: "Benchmarks", icon: "science", filledIcon: "science" },
];

/** Activity lives under Home; the nav highlights Home for these paths. */
export const ACTIVITY_PREFIX = "/dashboard/activity";

export const HOME_TABS: Array<{ href: string; label: string; icon: string }> = [
  { href: "/dashboard", label: "Overview", icon: "dashboard" },
  { href: ACTIVITY_PREFIX, label: "Activity", icon: "monitoring" },
];

export const PAGE_TITLES: Array<[prefix: string, title: string]> = [
  ["/welcome", "Welcome"],
  ["/dashboard/welcome", "Welcome"],
  ["/playground", "Playground"],
  ["/dashboard/playground", "Playground"],
  ["/models", "Models"],
  ["/dashboard/models", "Models"],
  ["/routing", "Routing"],
  ["/dashboard/routing", "Routing"],
  ["/activity", "Activity"],
  ["/dashboard/activity", "Activity"],
  ["/benchmarks", "Benchmarks"],
  ["/dashboard/benchmarks", "Benchmarks"],
  ["/settings", "Settings"],
  ["/dashboard/settings", "Settings"],
  ["/dev/ui", "UI kit"],
  ["/dashboard/dev/ui", "UI kit"],
  ["/control", "Sign in"],
];

export function isNavItemActive(href: string, pathname: string): boolean {
  // Home is a prefix of every dashboard route, so it must match exactly; the
  // Activity tab also belongs to Home.
  if (href === "/dashboard") {
    return pathname === "/dashboard" || pathname === "/" || pathname === ACTIVITY_PREFIX || pathname.startsWith(`${ACTIVITY_PREFIX}/`);
  }
  return pathname === href || pathname.startsWith(`${href}/`);
}

export function titleFor(pathname: string): string {
  const match = PAGE_TITLES.find(([prefix]) => pathname === prefix || pathname.startsWith(`${prefix}/`));
  return match?.[1] ?? (pathname === "/" ? "Home" : "Adaptive ModelPilot");
}
