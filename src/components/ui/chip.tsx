"use client";

import type { ButtonHTMLAttributes } from "react";
import { cn } from "@/lib/utils/cn";
import { Icon } from "./icon";

interface ChipProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  selected?: boolean;
  icon?: string;
  onRemove?: () => void;
  variant?: "filter" | "assist";
}

export function Chip({ selected, icon, onRemove, variant = "filter", className, children, ...props }: ChipProps) {
  const marker = selected ? <Icon name="check" size={16} /> : icon ? <Icon name={icon} size={16} /> : null;

  // A removable chip is a group of two buttons, never a button inside a button.
  if (onRemove) {
    return (
      <span
        className={cn(
          "inline-flex h-8 items-center rounded-pill border border-outline bg-surface text-on-surface-variant",
          className,
        )}
      >
        <button type="button" className="inline-flex h-full items-center gap-1.5 pl-3 pr-1 type-label-large" {...props}>
          {marker}
          <span>{children}</span>
        </button>
        <button
          type="button"
          aria-label={`Remove ${String(children)} filter`}
          onClick={onRemove}
          className="mr-1 rounded-full p-1 hover:bg-on-surface/10"
        >
          <Icon name="close" size={14} />
        </button>
      </span>
    );
  }

  return (
    <button
      type="button"
      aria-pressed={variant === "filter" ? selected : undefined}
      className={cn(
        "state-layer inline-flex h-8 items-center gap-1.5 rounded-pill border px-3 type-label-large",
        selected
          ? "border-transparent bg-secondary-container text-on-secondary-container"
          : "border-outline text-on-surface-variant hover:bg-on-surface/8",
        className,
      )}
      {...props}
    >
      {marker}
      <span>{children}</span>
    </button>
  );
}
