"use client";

import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils/cn";
import { Icon } from "./icon";

export interface MenuItem {
  label: string;
  icon?: string;
  onSelect?: () => void;
  danger?: boolean;
  disabled?: boolean;
  separatorBefore?: boolean;
}

export function Menu({
  trigger,
  items,
  align = "end",
  children,
}: {
  trigger: ReactNode;
  items?: MenuItem[];
  align?: "start" | "center" | "end";
  children?: ReactNode;
}) {
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>{trigger}</DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align={align}
          sideOffset={6}
          className="anim-menu z-[70] min-w-52 max-w-[calc(100vw-24px)] rounded-lg border border-outline-variant bg-surface-container-high p-1 shadow-menu"
        >
          {items?.map((item, index) => (
            <div key={`${item.label}-${index}`}>
              {item.separatorBefore ? <DropdownMenu.Separator className="my-1 h-px bg-outline-variant" /> : null}
              <DropdownMenu.Item
                disabled={item.disabled}
                onSelect={item.onSelect}
                className={cn(
                  "flex min-h-10 cursor-pointer select-none items-center gap-2 rounded-md px-3 py-1.5 type-body-medium outline-none data-[disabled]:pointer-events-none data-[disabled]:opacity-40 data-[highlighted]:bg-on-surface/8",
                  item.danger ? "text-error" : "text-on-surface",
                )}
              >
                {item.icon ? <Icon name={item.icon} size={18} /> : null}
                <span className="min-w-0 flex-1 truncate">{item.label}</span>
              </DropdownMenu.Item>
            </div>
          ))}
          {children}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
