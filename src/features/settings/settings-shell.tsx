"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { Icon } from "@/components/ui";
import { cn } from "@/lib/utils/cn";

export const SETTINGS_SECTIONS = [
  { slug: "providers", label: "Providers", icon: "dns", description: "Keys and local runtimes" },
  { slug: "access-keys", label: "Access keys", icon: "key", description: "Keys apps use to call the gateway" },
  { slug: "appearance", label: "Appearance", icon: "palette", description: "Theme and color" },
  { slug: "data-and-privacy", label: "Data & privacy", icon: "shield", description: "Logs and retention" },
  { slug: "about", label: "About", icon: "info", description: "Version and catalog" },
];

export function SettingsShell({ children }: { children: ReactNode }) {
  const pathname = usePathname() ?? "";
  const active = SETTINGS_SECTIONS.find((section) => pathname.endsWith(section.slug));

  return (
    <div className="grid gap-6 exp:grid-cols-[220px_minmax(0,1fr)]">
      <nav aria-label="Settings sections" className="hidden exp:block">
        <ul className="space-y-1">
          {SETTINGS_SECTIONS.map((section) => {
            const selected = active?.slug === section.slug;
            return (
              <li key={section.slug}>
                <Link
                  href={`/dashboard/settings/${section.slug}`}
                  aria-current={selected ? "page" : undefined}
                  className={cn(
                    "state-layer flex items-center gap-2 rounded-pill px-3 py-2 type-label-large",
                    selected
                      ? "bg-secondary-container text-on-secondary-container"
                      : "text-on-surface-variant hover:bg-on-surface/8",
                  )}
                >
                  <Icon name={section.icon} size={20} filled={selected} />
                  {section.label}
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>

      <div className="min-w-0">
        <Link
          href="/dashboard/settings"
          className="mb-3 inline-flex items-center gap-1 rounded-pill px-2 py-1 type-label-large text-primary hover:bg-primary/8 exp:hidden"
        >
          <Icon name="arrow_back" size={18} />
          All settings
        </Link>
        {children}
      </div>
    </div>
  );
}
