"use client";

import * as SelectPrimitive from "@radix-ui/react-select";
import { cn } from "@/lib/utils/cn";
import { Icon } from "./icon";

export interface SelectOption {
  value: string;
  label: string;
  icon?: string;
}

export interface SelectProps {
  value: string;
  onValueChange: (value: string) => void;
  options: SelectOption[];
  label: string;
  placeholder?: string;
  className?: string;
  size?: "sm" | "md";
  id?: string;
}

export function Select({
  value,
  onValueChange,
  options,
  label,
  placeholder = "Choose…",
  className,
  size = "md",
  id,
}: SelectProps) {
  return (
    <SelectPrimitive.Root value={value} onValueChange={onValueChange}>
      <SelectPrimitive.Trigger
        id={id}
        aria-label={label}
        className={cn(
          "state-layer inline-flex max-w-full items-center justify-between gap-2 rounded-field border border-outline bg-surface px-3 text-left type-body-medium text-on-surface hover:border-on-surface-variant",
          size === "md" ? "h-12 min-w-0 sm:min-w-40" : "h-9 min-w-0 sm:min-w-32",
          className,
        )}
      >
        <SelectPrimitive.Value placeholder={placeholder} />
        <SelectPrimitive.Icon>
          <Icon name="arrow_drop_down" size={20} className="text-on-surface-variant" />
        </SelectPrimitive.Icon>
      </SelectPrimitive.Trigger>
      <SelectPrimitive.Portal>
        <SelectPrimitive.Content
          position="popper"
          sideOffset={4}
          className="anim-menu z-[70] max-h-80 min-w-[var(--radix-select-trigger-width)] max-w-[calc(100vw-24px)] overflow-hidden rounded-lg border border-outline-variant bg-surface-container-high p-1 shadow-menu"
        >
          <SelectPrimitive.Viewport>
            {options.map((option) => (
              <SelectPrimitive.Item
                key={option.value}
                value={option.value}
                className="flex h-10 cursor-pointer select-none items-center gap-2 rounded-md px-3 type-body-medium text-on-surface outline-none data-[highlighted]:bg-on-surface/8"
              >
                {option.icon ? <Icon name={option.icon} size={18} /> : null}
                <SelectPrimitive.ItemText>{option.label}</SelectPrimitive.ItemText>
                <SelectPrimitive.ItemIndicator className="ml-auto">
                  <Icon name="check" size={18} className="text-primary" />
                </SelectPrimitive.ItemIndicator>
              </SelectPrimitive.Item>
            ))}
          </SelectPrimitive.Viewport>
        </SelectPrimitive.Content>
      </SelectPrimitive.Portal>
    </SelectPrimitive.Root>
  );
}
