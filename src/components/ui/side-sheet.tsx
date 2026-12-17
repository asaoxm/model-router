"use client";

import * as DialogPrimitive from "@radix-ui/react-dialog";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils/cn";
import { Icon } from "./icon";

export interface SideSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  children: ReactNode;
  footer?: ReactNode;
  width?: "default" | "wide";
}

/**
 * Detail belongs in a sheet: bottom sheet on compact screens, a 400 dp side
 * sheet from 600 px up. Never a dialog on top of a dialog — sheets stack.
 */
export function SideSheet({ open, onOpenChange, title, description, children, footer, width = "default" }: SideSheetProps) {
  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="anim-overlay fixed inset-0 z-[75] bg-scrim/40" />
        <DialogPrimitive.Content
          className={cn(
            "anim-sheet fixed inset-x-0 bottom-0 z-[76] flex max-h-[88dvh] flex-col rounded-t-sheet bg-surface-container-low shadow-dialog",
            "sm:inset-y-0 sm:left-auto sm:right-0 sm:h-full sm:max-h-none sm:rounded-none sm:rounded-l-sheet",
            width === "default" ? "sm:w-[400px]" : "sm:w-[560px]",
          )}
        >
          <div className="flex items-start justify-between gap-4 border-b border-outline-variant px-5 py-4">
            <div>
              <DialogPrimitive.Title className="type-title-large text-on-surface">{title}</DialogPrimitive.Title>
              {description ? (
                <DialogPrimitive.Description className="mt-1 type-body-medium text-on-surface-variant">
                  {description}
                </DialogPrimitive.Description>
              ) : null}
            </div>
            <DialogPrimitive.Close asChild>
              <button
                type="button"
                aria-label="Close"
                className="state-layer flex h-10 w-10 shrink-0 items-center justify-center rounded-pill text-on-surface-variant hover:bg-on-surface/8"
              >
                <Icon name="close" size={20} />
              </button>
            </DialogPrimitive.Close>
          </div>
          <div className="m3-scroll flex-1 overflow-y-auto px-5 py-4">{children}</div>
          {footer ? (
            <div className="flex flex-wrap items-center justify-end gap-2 border-t border-outline-variant px-5 py-3">
              {footer}
            </div>
          ) : null}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
