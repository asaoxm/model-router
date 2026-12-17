"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Icon } from "@/components/ui";
import { cn } from "@/lib/utils/cn";
import { NAV_ITEMS, isNavItemActive } from "./nav-items";

export function NavigationBar() {
  const pathname = usePathname() ?? "/";

  return (
    <nav
      aria-label="Primary"
      className="fixed inset-x-0 bottom-0 z-40 border-t border-outline-variant/60 bg-surface-container pb-[env(safe-area-inset-bottom)] nav:hidden"
    >
      <ul className="flex h-16 items-stretch">
        {NAV_ITEMS.map((item) => {
          const active = isNavItemActive(item.href, pathname);
          return (
            <li key={item.href} className="flex min-w-0 flex-1 items-center justify-center">
              <Link
                href={item.href}
                aria-current={active ? "page" : undefined}
                className="flex w-full min-w-0 flex-col items-center gap-1 px-0.5 py-1"
              >
                <span
                  className={cn(
                    "flex h-8 w-14 max-w-full items-center justify-center rounded-pill transition-colors sm:w-16",
                    active ? "bg-secondary-container text-on-secondary-container" : "text-on-surface-variant",
                  )}
                >
                  <Icon name={active ? item.filledIcon : item.icon} filled={active} size={24} />
                </span>
                <span
                  className={cn(
                    "max-w-full truncate type-label-medium",
                    active ? "text-on-surface" : "text-on-surface-variant",
                  )}
                >
                  {item.label}
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
