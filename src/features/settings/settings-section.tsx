"use client";

import Link from "next/link";
import { Button, EmptyState } from "@/components/ui";
import { AboutSection } from "./about-section";
import { AccessKeysSection } from "./access-keys-section";
import { AppearanceSection } from "./appearance-section";
import { DataPrivacySection } from "./data-privacy-section";
import { ProvidersSection } from "./providers-section";
import { SettingsShell, SETTINGS_SECTIONS } from "./settings-shell";

export function SettingsSection({ slug }: { slug: string }) {
  const known = SETTINGS_SECTIONS.some((section) => section.slug === slug);

  return (
    <SettingsShell>
      {!known ? (
        <EmptyState
          icon="search_off"
          title="Section not found"
          description="That settings section doesn't exist."
          action={
            <Link href="/dashboard/settings">
              <Button variant="tonal">All settings</Button>
            </Link>
          }
        />
      ) : slug === "providers" ? (
        <ProvidersSection />
      ) : slug === "access-keys" ? (
        <AccessKeysSection />
      ) : slug === "appearance" ? (
        <AppearanceSection />
      ) : slug === "data-and-privacy" ? (
        <DataPrivacySection />
      ) : (
        <AboutSection />
      )}
    </SettingsShell>
  );
}
