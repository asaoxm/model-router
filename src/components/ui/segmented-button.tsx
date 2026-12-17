"use client";

import { useRef } from "react";
import { cn } from "@/lib/utils/cn";
import { Icon } from "./icon";

export interface SegmentOption {
  value: string;
  label: string;
  icon?: string;
}

export function SegmentedButton({
  value,
  onChange,
  options,
  label,
  className,
}: {
  value: string;
  onChange: (value: string) => void;
  options: SegmentOption[];
  label: string;
  className?: string;
}) {
  const refs = useRef<Array<HTMLButtonElement | null>>([]);

  const onKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
    event.preventDefault();
    const delta = event.key === "ArrowRight" ? 1 : -1;
    const next = (index + delta + options.length) % options.length;
    refs.current[next]?.focus();
    const option = options[next];
    if (option) onChange(option.value);
  };

  return (
    <div
      role="radiogroup"
      aria-label={label}
      className={cn("inline-flex max-w-full flex-wrap rounded-pill border border-outline p-0.5", className)}
    >
      {options.map((option, index) => {
        const selected = option.value === value;
        return (
          <button
            key={option.value}
            ref={(node) => {
              refs.current[index] = node;
            }}
            type="button"
            role="radio"
            aria-checked={selected}
            tabIndex={selected ? 0 : -1}
            onClick={() => onChange(option.value)}
            onKeyDown={(event) => onKeyDown(event, index)}
            className={cn(
              "state-layer inline-flex min-h-9 items-center gap-1.5 rounded-pill px-3 type-label-large sm:h-8 sm:min-h-0 sm:px-4",
              selected
                ? "bg-secondary-container text-on-secondary-container"
                : "text-on-surface-variant hover:bg-on-surface/8",
            )}
          >
            {option.icon ? <Icon name={option.icon} size={16} filled={selected} /> : null}
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
