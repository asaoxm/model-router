import { cn } from "@/lib/utils/cn";

export function LinearProgress({ label, className }: { label?: string; className?: string }) {
  return (
    <div
      role="progressbar"
      aria-label={label ?? "Loading"}
      aria-valuetext={label ?? "Loading"}
      className={cn("h-1 w-full overflow-hidden rounded-pill bg-surface-container-highest", className)}
    >
      <div
        className="h-full w-full origin-left bg-primary"
        style={{ animation: "indeterminate 1.4s var(--ease-standard) infinite" }}
      />
    </div>
  );
}

export function Skeleton({ className }: { className?: string }) {
  return (
    <div
      aria-hidden="true"
      className={cn(
        "relative overflow-hidden rounded-md bg-surface-container-high",
        "after:absolute after:inset-0 after:-translate-x-full after:bg-gradient-to-r after:from-transparent after:via-on-surface/6 after:to-transparent",
        "after:content-['']",
        className,
      )}
      style={{ animation: "shimmer 1.6s infinite" }}
    />
  );
}
