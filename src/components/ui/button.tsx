"use client";

import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils/cn";
import { Icon } from "./icon";

const buttonVariants = cva(
  "state-layer inline-flex select-none items-center justify-center gap-2 rounded-pill type-label-large whitespace-nowrap disabled:pointer-events-none disabled:opacity-40",
  {
    variants: {
      variant: {
        filled: "bg-primary text-on-primary hover:bg-primary/90 active:bg-primary/80",
        tonal: "bg-secondary-container text-on-secondary-container hover:bg-secondary-container/85",
        outlined: "border border-outline text-primary hover:bg-primary/8",
        text: "text-primary hover:bg-primary/8",
        danger: "bg-error text-on-error hover:bg-error/90",
      },
      size: {
        sm: "h-9 px-4",
        md: "h-11 px-5",
        lg: "h-12 px-6",
      },
    },
    defaultVariants: { variant: "filled", size: "md" },
  },
);

export interface ButtonProps
  extends ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {
  icon?: string;
  trailingIcon?: string;
  loading?: boolean;
  children?: ReactNode;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { className, variant, size, icon, trailingIcon, loading, children, disabled, type = "button", ...props },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      className={cn(buttonVariants({ variant, size }), className)}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      {...props}
    >
      {loading ? (
        <Icon name="progress_activity" size={18} className="animate-spin" />
      ) : icon ? (
        <Icon name={icon} size={18} />
      ) : null}
      {children ? <span>{children}</span> : null}
      {trailingIcon ? <Icon name={trailingIcon} size={18} /> : null}
    </button>
  );
});

export { buttonVariants };
