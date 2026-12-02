import type { ReactNode } from "react";
import { cn } from "@/lib/utils/cn";
import { Icon } from "./icon";

export function EmptyState({
  icon = "inbox",
  title,
  description,
  action,
  className,
}: {
  icon?: string;
  title: string;
  description: string;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("flex flex-col items-center justify-center px-6 py-14 text-center", className)}>
      <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-surface-container-high text-on-surface-variant">
        <Icon name={icon} size={24} />
      </div>
      <p className="type-title-medium text-on-surface">{title}</p>
      <p className="mt-1 max-w-md type-body-medium text-on-surface-variant">{description}</p>
      {action ? <div className="mt-4">{action}</div> : null}
    </div>
  );
}
