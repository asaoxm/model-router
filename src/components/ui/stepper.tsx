import { cn } from "@/lib/utils/cn";

export function Stepper({
  steps,
  current,
  className,
}: {
  steps: string[];
  current: number;
  className?: string;
}) {
  return (
    <ol className={cn("flex items-center justify-center gap-2", className)} aria-label={`Step ${current + 1} of ${steps.length}`}>
      {steps.map((step, index) => {
        const done = index < current;
        const active = index === current;
        return (
          <li key={step} className="flex items-center gap-2">
            <span
              className={cn(
                "flex h-2.5 items-center rounded-pill transition-all",
                active ? "w-8 bg-primary" : done ? "w-2.5 bg-primary/60" : "w-2.5 bg-outline-variant",
              )}
              aria-current={active ? "step" : undefined}
            />
            <span className="sr-only">
              {step}
              {active ? " (current step)" : ""}
            </span>
          </li>
        );
      })}
    </ol>
  );
}
