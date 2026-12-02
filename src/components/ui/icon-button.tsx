"use client";

import { forwardRef, type ButtonHTMLAttributes } from "react";
import { cn } from "@/lib/utils/cn";
import { Icon } from "./icon";

export interface IconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  icon: string;
  /** Icon-only controls must carry an accessible name. */
  label: string;
  filled?: boolean;
  selected?: boolean;
  size?: "sm" | "md";
}

export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  { icon, label, filled, selected, size = "md", className, type = "button", ...props },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      aria-label={label}
      title={label}
      aria-pressed={selected}
      className={cn(
        "state-layer inline-flex shrink-0 items-center justify-center rounded-pill text-on-surface-variant hover:bg-on-surface/8",
        size === "md" ? "h-11 w-11" : "h-9 w-9",
        selected && "bg-secondary-container text-on-secondary-container",
        className,
      )}
      {...props}
    >
      <Icon name={icon} filled={filled ?? selected} size={size === "md" ? 22 : 20} />
    </button>
  );
});
