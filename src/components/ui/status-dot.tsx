import { cn } from "@/lib/utils/cn";

export type Tone = "success" | "warning" | "error" | "neutral" | "primary";

const TONE_BG: Record<Tone, string> = {
  success: "bg-success",
  warning: "bg-warning",
  error: "bg-error",
  neutral: "bg-outline",
  primary: "bg-primary",
};

const TONE_TEXT: Record<Tone, string> = {
  success: "text-success",
  warning: "text-warning",
  error: "text-error",
  neutral: "text-on-surface-variant",
  primary: "text-primary",
};

const TONE_CONTAINER: Record<Tone, string> = {
  success: "bg-success-container text-on-success-container",
  warning: "bg-warning-container text-on-warning-container",
  error: "bg-error-container text-on-error-container",
  neutral: "bg-surface-container-high text-on-surface-variant",
  primary: "bg-primary-container text-on-primary-container",
};

export function StatusDot({ tone, label, className }: { tone: Tone; label: string; className?: string }) {
  return (
    <span className={cn("inline-flex items-center gap-1.5 type-label-large", TONE_TEXT[tone], className)}>
      <span className={cn("h-2 w-2 rounded-full", TONE_BG[tone])} aria-hidden="true" />
      {label}
    </span>
  );
}

export function Badge({
  tone = "neutral",
  children,
  icon,
  className,
}: {
  tone?: Tone;
  children: React.ReactNode;
  icon?: string;
  className?: string;
}) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-pill px-2 py-0.5 type-label-medium",
        TONE_CONTAINER[tone],
        className,
      )}
    >
      {icon ? <span className="material-symbols-rounded" style={{ fontSize: 14 }} aria-hidden="true">{icon}</span> : null}
      {children}
    </span>
  );
}
