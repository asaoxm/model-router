import type { ReactNode } from "react";
import { cn } from "@/lib/utils/cn";

export function List({ children, className, label }: { children: ReactNode; className?: string; label?: string }) {
  return (
    <ul aria-label={label} className={cn("divide-y divide-outline-variant/60", className)}>
      {children}
    </ul>
  );
}

export function ListItem({
  leading,
  title,
  description,
  trailing,
  className,
}: {
  leading?: ReactNode;
  title: ReactNode;
  description?: ReactNode;
  trailing?: ReactNode;
  className?: string;
}) {
  return (
    <li className={cn("flex items-center gap-3 py-3", className)}>
      {leading}
      <div className="min-w-0 flex-1">
        <div className="type-body-medium text-on-surface">{title}</div>
        {description ? <div className="type-body-medium text-on-surface-variant">{description}</div> : null}
      </div>
      {trailing}
    </li>
  );
}
