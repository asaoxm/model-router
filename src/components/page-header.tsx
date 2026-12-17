import type { ReactNode } from "react";
import { cn } from "@/lib/utils/cn";

export function PageHeader({
  description,
  actions,
  className,
}: {
  description?: string;
  actions?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("mb-5 flex flex-wrap items-center justify-between gap-3", className)}>
      {description ? (
        <p className="max-w-[640px] type-body-large text-on-surface-variant">{description}</p>
      ) : (
        <span />
      )}
      {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
    </div>
  );
}
