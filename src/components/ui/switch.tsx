"use client";

import * as SwitchPrimitive from "@radix-ui/react-switch";
import { useId } from "react";
import { cn } from "@/lib/utils/cn";

export interface SwitchProps {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  label: string;
  description?: string;
  disabled?: boolean;
  className?: string;
}

export function Switch({ checked, onCheckedChange, label, description, disabled, className }: SwitchProps) {
  const id = useId();
  const labelId = `${id}-label`;
  const descriptionId = `${id}-description`;
  return (
    <div className={cn("flex items-start justify-between gap-6 py-3", className)}>
      <div className="min-w-0">
        <span id={labelId} className="block type-body-large text-on-surface">
          {label}
        </span>
        {description ? (
          <p id={descriptionId} className="mt-1 type-body-medium text-on-surface-variant">
            {description}
          </p>
        ) : null}
      </div>
      <SwitchPrimitive.Root
        id={id}
        aria-labelledby={labelId}
        aria-describedby={description ? descriptionId : undefined}
        checked={checked}
        disabled={disabled}
        onCheckedChange={onCheckedChange}
        className={cn(
          "relative mt-0.5 inline-flex h-8 w-[52px] shrink-0 cursor-pointer items-center rounded-full border-2 transition-colors disabled:opacity-40",
          checked ? "border-primary bg-primary" : "border-outline bg-surface-container-highest",
        )}
      >
        <SwitchPrimitive.Thumb
          className={cn(
            "block rounded-full transition-transform duration-200 data-[state=unchecked]:bg-outline data-[state=checked]:bg-on-primary",
            checked ? "h-6 w-6 translate-x-[22px]" : "h-4 w-4 translate-x-1",
          )}
        />
      </SwitchPrimitive.Root>
    </div>
  );
}
