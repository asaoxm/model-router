"use client";

import * as DialogPrimitive from "@radix-ui/react-dialog";
import * as VisuallyHidden from "@radix-ui/react-visually-hidden";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { Icon, useSnackbar } from "@/components/ui";
import { useModelSearch, useStatus } from "@/lib/api/queries";
import { useDebouncedValue } from "@/lib/hooks/use-debounced-value";
import { cn } from "@/lib/utils/cn";
import { NAV_ITEMS } from "./nav-items";

interface PaletteItem {
  id: string;
  group: string;
  label: string;
  hint?: string;
  icon: string;
  run: () => void;
}

const SETTINGS_SECTIONS = [
  { slug: "providers", label: "Providers", icon: "dns" },
  { slug: "access-keys", label: "Access keys", icon: "key" },
  { slug: "appearance", label: "Appearance", icon: "palette" },
  { slug: "data-and-privacy", label: "Data & privacy", icon: "shield" },
  { slug: "about", label: "About", icon: "info" },
];

export function CommandPalette({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const router = useRouter();
  const { show } = useSnackbar();
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const debounced = useDebouncedValue(query, 180);
  const { data: models } = useModelSearch(debounced.trim());
  const status = useStatus();

  const items = useMemo<PaletteItem[]>(() => {
    const go = (href: string) => () => {
      onOpenChange(false);
      router.push(href);
    };
    const pages: PaletteItem[] = [
      ...NAV_ITEMS.map((item) => ({
        id: `page-${item.href}`,
        group: "Go to",
        label: item.label,
        icon: item.icon,
        run: go(item.href),
      })),
      {
        id: "page-activity",
        group: "Go to",
        label: "Activity",
        icon: "monitoring",
        run: go("/dashboard/activity"),
      },
      ...SETTINGS_SECTIONS.map((section) => ({
        id: `settings-${section.slug}`,
        group: "Go to",
        label: `Settings · ${section.label}`,
        icon: section.icon,
        run: go(`/dashboard/settings/${section.slug}`),
      })),
    ];

    const actions: PaletteItem[] = [
      {
        id: "copy-base-url",
        group: "Actions",
        label: "Copy base URL",
        icon: "link",
        run: () => {
          const base = status.data?.baseUrl ?? "http://localhost:8787/api/v1";
          void navigator.clipboard.writeText(base);
          onOpenChange(false);
          show({ message: `Copied ${base}` });
        },
      },
      {
        id: "new-chat",
        group: "Actions",
        label: "New chat",
        icon: "add_comment",
        run: go("/dashboard/playground?new=1"),
      },
      {
        id: "welcome",
        group: "Actions",
        label: "Run first-run setup again",
        icon: "waving_hand",
        run: go("/dashboard/welcome"),
      },
    ];

    const modelItems: PaletteItem[] =
      models?.items.map((model) => ({
        id: `model-${model.id}`,
        group: "Models",
        label: model.slug,
        hint: model.author,
        icon: "grid_view",
        run: go(`/dashboard/models?model=${encodeURIComponent(model.id)}`),
      })) ?? [];

    const q = query.trim().toLowerCase();
    const matches = (item: PaletteItem) =>
      !q || item.label.toLowerCase().includes(q) || item.hint?.toLowerCase().includes(q);

    if (!q) return [...pages, ...actions];
    return [...pages.filter(matches), ...modelItems, ...actions.filter(matches)];
  }, [models, onOpenChange, query, router, show, status.data?.baseUrl]);

  const groups = useMemo(() => {
    const out: Array<{ name: string; items: Array<PaletteItem & { index: number }> }> = [];
    items.forEach((item, index) => {
      const last = out.at(-1);
      if (last && last.name === item.group) last.items.push({ ...item, index });
      else out.push({ name: item.group, items: [{ ...item, index }] });
    });
    return out;
  }, [items]);

  const current = items[Math.min(active, Math.max(items.length - 1, 0))];

  const onKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActive((index) => Math.min(index + 1, items.length - 1));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActive((index) => Math.max(index - 1, 0));
    } else if (event.key === "Enter") {
      event.preventDefault();
      current?.run();
    }
  };

  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="anim-overlay fixed inset-0 z-[90] bg-scrim/40 backdrop-blur-[2px]" />
        <DialogPrimitive.Content className="anim-menu fixed left-1/2 top-20 z-[91] w-[calc(100vw-32px)] max-w-[600px] -translate-x-1/2 overflow-hidden rounded-2xl bg-surface-container-high shadow-dialog">
          <VisuallyHidden.Root>
            <DialogPrimitive.Title>Search or jump to</DialogPrimitive.Title>
            <DialogPrimitive.Description>Find a page, model, setting, or action.</DialogPrimitive.Description>
          </VisuallyHidden.Root>

          <div className="flex items-center gap-3 border-b border-outline-variant px-4">
            <Icon name="search" size={22} className="text-on-surface-variant" />
            <input
              autoFocus
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setActive(0);
              }}
              onKeyDown={onKeyDown}
              placeholder="Search or jump to…"
              aria-label="Search or jump to"
              className="h-14 w-full bg-transparent type-body-large text-on-surface outline-none placeholder:text-on-surface-variant"
            />
            <kbd className="rounded border border-outline-variant px-1.5 py-0.5 type-label-medium text-on-surface-variant">
              esc
            </kbd>
          </div>

          <div className="m3-scroll max-h-[min(60vh,420px)] overflow-y-auto p-2" role="listbox" aria-label="Results">
            {items.length === 0 ? (
              <p className="px-3 py-6 text-center type-body-medium text-on-surface-variant">
                No matches for “{query}”.
              </p>
            ) : (
              groups.map((group) => (
                <div key={group.name} role="group" aria-label={group.name}>
                  <p aria-hidden="true" className="px-3 pb-1 pt-3 type-label-medium uppercase tracking-wide text-on-surface-variant">
                    {group.name}
                  </p>
                  {group.items.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      role="option"
                      aria-selected={item.index === active}
                      onMouseMove={() => setActive(item.index)}
                      onClick={item.run}
                      className={cn(
                        "flex h-11 w-full items-center gap-3 rounded-lg px-3 text-left",
                        item.index === active
                          ? "bg-secondary-container text-on-secondary-container"
                          : "text-on-surface",
                      )}
                    >
                      <Icon name={item.icon} size={20} className="text-on-surface-variant" />
                      <span className="flex-1 truncate type-body-medium">{item.label}</span>
                      {item.hint ? (
                        <span className="truncate type-label-medium text-on-surface-variant">{item.hint}</span>
                      ) : null}
                    </button>
                  ))}
                </div>
              ))
            )}
          </div>

          <div className="flex items-center gap-4 border-t border-outline-variant px-4 py-2 type-label-medium text-on-surface-variant">
            <span>↑↓ to navigate</span>
            <span>↵ to open</span>
            <span className="ml-auto">esc to close</span>
          </div>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
