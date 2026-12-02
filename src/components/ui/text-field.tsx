"use client";

import { forwardRef, useId, type InputHTMLAttributes, type ReactNode } from "react";
import { cn } from "@/lib/utils/cn";
import { Icon } from "./icon";

export interface TextFieldProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "size"> {
  label: string;
  helper?: string;
  error?: string;
  leadingIcon?: string;
  trailing?: ReactNode;
  hideLabel?: boolean;
}

export const TextField = forwardRef<HTMLInputElement, TextFieldProps>(function TextField(
  { label, helper, error, leadingIcon, trailing, hideLabel, className, id, ...props },
  ref,
) {
  const autoId = useId();
  const fieldId = id ?? autoId;
  const describedBy = error ? `${fieldId}-error` : helper ? `${fieldId}-helper` : undefined;

  return (
    <div className={cn("w-full", className)}>
      <label
        htmlFor={fieldId}
        className={cn("mb-1.5 block type-label-large text-on-surface-variant", hideLabel && "sr-only")}
      >
        {label}
      </label>
      <div
        className={cn(
          "flex min-h-12 items-center gap-2 rounded-field border bg-surface px-3 transition-colors focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-primary",
          error ? "border-error" : "border-outline hover:border-on-surface-variant",
        )}
      >
        {leadingIcon ? <Icon name={leadingIcon} size={20} className="text-on-surface-variant" /> : null}
        <input
          ref={ref}
          id={fieldId}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy}
          className="h-12 w-full min-w-0 bg-transparent type-body-large text-on-surface outline-none placeholder:text-on-surface-variant/70"
          {...props}
        />
        {trailing}
      </div>
      {error ? (
        <p id={`${fieldId}-error`} className="mt-1 flex items-center gap-1 type-body-medium text-error">
          <Icon name="error" size={16} />
          {error}
        </p>
      ) : helper ? (
        <p id={`${fieldId}-helper`} className="mt-1 type-body-medium text-on-surface-variant">
          {helper}
        </p>
      ) : null}
    </div>
  );
});
