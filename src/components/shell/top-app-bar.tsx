"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { IconButton } from "@/components/ui";
import { cn } from "@/lib/utils/cn";
import { AccountMenu } from "./account-menu";
import { titleFor } from "./nav-items";

export function TopAppBar({ onOpenSearch, member = false }: { onOpenSearch: () => void; member?: boolean }) {
  const pathname = usePathname() ?? "/";
  const title = titleFor(pathname);
  const settingsActive = pathname.startsWith("/dashboard/settings") || pathname.startsWith("/settings");

  return (
    <header
      className={cn(
        "sticky top-0 z-30 flex h-16 items-center gap-3 border-b border-outline-variant/60 bg-surface/95 backdrop-blur",
        member ? "px-4 nav:px-6" : "px-4 nav:pl-[calc(80px+24px)] nav:pr-6",
      )}
    >
      <h1 className="type-title-large truncate text-on-surface">{title}</h1>

      {/* `flex-1`, not `w-full`, so the search yields space to the title instead of
          squeezing it to an ellipsis at tablet widths. */}
      {member ? null : <button
        type="button"
        onClick={onOpenSearch}
        className="state-layer ml-auto hidden h-10 max-w-sm flex-1 items-center gap-2 rounded-pill bg-surface-container-high px-4 text-left type-body-medium text-on-surface-variant hover:bg-surface-container-highest sm:flex"
      >
        <span className="material-symbols-rounded" style={{ fontSize: 20 }} aria-hidden="true">
          search
        </span>
        <span className="flex-1 truncate">Search or jump to…</span>
        <kbd className="rounded border border-outline-variant px-1.5 py-0.5 type-label-medium">Ctrl K</kbd>
      </button>}

      <div className={cn("ml-auto flex items-center gap-1", !member && "sm:ml-2")}>
        {member ? null : <IconButton icon="search" label="Search" onClick={onOpenSearch} className="sm:hidden" />}
        {member ? null : <Link
          href="/dashboard/settings/providers"
          aria-label="Settings"
          aria-current={settingsActive ? "page" : undefined}
          className={cn(
            "state-layer flex h-11 w-11 items-center justify-center rounded-pill text-on-surface-variant hover:bg-on-surface/8",
            settingsActive && "bg-secondary-container text-on-secondary-container",
          )}
        >
          <span className="material-symbols-rounded" aria-hidden="true">
            settings
          </span>
        </Link>}
        <AccountMenu />
      </div>
    </header>
  );
}
