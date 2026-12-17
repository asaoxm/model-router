"use client";

import { forwardRef, type InputHTMLAttributes } from "react";
import { cn } from "@/lib/utils/cn";
import { Icon } from "./icon";

export interface SearchBarProps extends InputHTMLAttributes<HTMLInputElement> {
  onClear?: () => void;
  shortcut?: string;
}

export const SearchBar = forwardRef<HTMLInputElement, SearchBarProps>(function SearchBar(
  { className, onClear, shortcut, value, ...props },
  ref,
) {
  return (
    <div
      className={cn(
        "flex h-12 flex-1 items-center gap-2 rounded-pill bg-surface-container-high px-4 focus-within:outline-2 focus-within:outline-offset-1 focus-within:outline-primary",
        className,
      )}
    >
      <Icon name="search" size={20} className="text-on-surface-variant" />
      <input
        ref={ref}
        type="search"
        value={value}
        className="h-full w-full min-w-0 bg-transparent type-body-large text-on-surface outline-none placeholder:text-on-surface-variant [&::-webkit-search-cancel-button]:hidden"
        {...props}
      />
      {value ? (
        <button
          type="button"
          aria-label="Clear search"
          onClick={onClear}
          className="rounded-pill p-1 text-on-surface-variant hover:bg-on-surface/8"
        >
          <Icon name="close" size={18} />
        </button>
      ) : shortcut ? (
        <kbd className="hidden rounded border border-outline-variant px-1.5 py-0.5 type-label-medium text-on-surface-variant sm:inline">
          {shortcut}
        </kbd>
      ) : null}
    </div>
  );
});
