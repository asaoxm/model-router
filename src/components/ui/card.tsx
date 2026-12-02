import type { HTMLAttributes } from "react";
import { cn } from "@/lib/utils/cn";

export interface CardProps extends HTMLAttributes<HTMLDivElement> {
  variant?: "filled" | "outlined" | "low";
  padded?: boolean;
}

export function Card({ className, variant = "filled", padded = true, ...props }: CardProps) {
  return (
    <div
      className={cn(
        "rounded-card",
        variant === "filled" && "bg-surface-container-low",
        variant === "low" && "bg-surface-container-lowest",
        variant === "outlined" && "border border-outline-variant bg-surface",
        padded && "p-5 md:p-6",
        className,
      )}
      {...props}
    />
  );
}

export function CardHeader({
  title,
  description,
  action,
  className,
}: {
  title: string;
  description?: string;
  action?: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("flex items-start justify-between gap-4", className)}>
      <div>
        <h2 className="type-title-medium text-on-surface">{title}</h2>
        {description ? <p className="mt-1 type-body-medium text-on-surface-variant">{description}</p> : null}
      </div>
      {action}
    </div>
  );
}
