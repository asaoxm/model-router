import type { CSSProperties } from "react";
import { cn } from "@/lib/utils/cn";

export interface IconProps {
  name: string;
  /** Filled variant, used for the selected navigation item. */
  filled?: boolean;
  size?: number;
  className?: string;
  /** Provide a label only when the icon is the sole content of a control. */
  label?: string;
  style?: CSSProperties;
}

export function Icon({ name, filled, size = 24, className, label, style }: IconProps) {
  return (
    <span
      className={cn("material-symbols-rounded shrink-0", className)}
      style={{
        fontSize: size,
        fontVariationSettings: filled ? "'FILL' 1, 'wght' 400, 'GRAD' 0, 'opsz' 24" : undefined,
        ...style,
      }}
      aria-hidden={label ? undefined : true}
      aria-label={label}
      role={label ? "img" : undefined}
    >
      {name}
    </span>
  );
}
