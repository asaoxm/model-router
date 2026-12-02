"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { Card, Icon } from "@/components/ui";
import { useWindowSizeClass } from "@/lib/hooks/use-media-query";
import { SETTINGS_SECTIONS } from "@/features/settings/settings-shell";

export default function SettingsIndexPage() {
  const router = useRouter();
  const size = useWindowSizeClass();

  // Expanded screens use a list-detail layout, so send people straight in.
  useEffect(() => {
    if (size === "expanded") router.replace("/dashboard/settings/providers");
  }, [router, size]);

  return (
    <div className="mx-auto max-w-[720px]">
      <h2 className="type-title-large text-on-surface">Settings</h2>
      <p className="mt-1 type-body-medium text-on-surface-variant">Five sections, nothing else.</p>
      <Card padded={false} className="mt-4 overflow-hidden">
        <ul className="divide-y divide-outline-variant/60">
          {SETTINGS_SECTIONS.map((section) => (
            <li key={section.slug}>
              <Link
                href={`/dashboard/settings/${section.slug}`}
                className="flex items-center gap-3 px-4 py-3.5 hover:bg-surface-container-high/60"
              >
                <span className="flex h-9 w-9 items-center justify-center rounded-full bg-surface-container-high text-on-surface-variant">
                  <Icon name={section.icon} size={20} />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block type-body-large text-on-surface">{section.label}</span>
                  <span className="block type-label-medium text-on-surface-variant">{section.description}</span>
                </span>
                <Icon name="chevron_right" size={20} className="text-on-surface-variant" />
              </Link>
            </li>
          ))}
        </ul>
      </Card>
    </div>
  );
}
