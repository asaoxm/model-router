"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Icon } from "@/components/ui";
import { cn } from "@/lib/utils/cn";
import { ACTIVITY_PREFIX, HOME_TABS } from "./nav-items";

/** Overview / Activity tabs that live under the Home destination. */
export function HomeTabs() {
  const pathname = usePathname() ?? "/dashboard";
  const onActivity = pathname === ACTIVITY_PREFIX || pathname.startsWith(`${ACTIVITY_PREFIX}/`);

  return (
    <nav aria-label="Home sections" className="mb-5 border-b border-outline-variant">
      <ul className="flex items-center gap-1">
        {HOME_TABS.map((tab) => {
          const active = tab.href === ACTIVITY_PREFIX ? onActivity : !onActivity;
          return (
            <li key={tab.href}>
              <Link
                href={tab.href}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "state-layer -mb-px inline-flex h-11 items-center gap-2 rounded-t-lg border-b-2 px-3 type-label-large",
                  active
                    ? "border-primary text-primary"
                    : "border-transparent text-on-surface-variant hover:bg-on-surface/8",
                )}
              >
                <Icon name={tab.icon} size={18} filled={active} />
                {tab.label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
