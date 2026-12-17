"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Icon } from "@/components/ui";
import { BrandMark } from "@/components/brand-mark";
import { cn } from "@/lib/utils/cn";
import { NAV_ITEMS, isNavItemActive } from "./nav-items";

export function NavigationRail() {
  const pathname = usePathname() ?? "/";

  return (
    <nav
      aria-label="Primary"
      className="fixed inset-y-0 left-0 z-40 hidden w-20 flex-col items-center border-r border-outline-variant/60 bg-surface nav:flex"
    >
      <Link
        href="/"
        aria-label="Adaptive ModelPilot home"
        className="mt-3 flex h-11 w-11 items-center justify-center"
      >
        <BrandMark className="h-11 w-11 rounded-2xl" />
      </Link>
      <ul className="mt-4 flex w-full flex-col items-center gap-1">
        {NAV_ITEMS.map((item) => {
          const active = isNavItemActive(item.href, pathname);
          return (
            <li key={item.href} className="w-full px-2">
              <Link
                href={item.href}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "state-layer flex h-14 flex-col items-center justify-center gap-1 rounded-2xl",
                  active
                    ? "bg-secondary-container text-on-secondary-container"
                    : "text-on-surface-variant hover:bg-on-surface/8",
                )}
              >
                <Icon name={active ? item.filledIcon : item.icon} filled={active} size={24} />
                <span className="type-label-medium">{item.label}</span>
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
