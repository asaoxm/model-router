import Link from "next/link";
import { cn } from "@/lib/utils/cn";
import { Sparkline } from "./sparkline";

export interface StatCardProps {
  label: string;
  value: string;
  detail?: string;
  series: number[];
  href: string;
  className?: string;
}

export function StatCard({ label, value, detail, series, href, className }: StatCardProps) {
  return (
    <Link
      href={href}
      className={cn(
        "state-layer group flex flex-col justify-between gap-3 rounded-card bg-surface-container-low p-4 hover:bg-surface-container-high md:p-5",
        className,
      )}
    >
      <div className="flex items-start justify-between gap-2">
        <span className="type-label-large text-on-surface-variant">{label}</span>
        <span className="material-symbols-rounded text-on-surface-variant transition-transform group-hover:translate-x-0.5" style={{ fontSize: 18 }} aria-hidden="true">
          arrow_forward
        </span>
      </div>
      <div className="flex items-end justify-between gap-2">
        <div className="min-w-0">
          <p className="type-title-large text-on-surface">{value}</p>
          {detail ? <p className="mt-0.5 truncate type-label-medium text-on-surface-variant">{detail}</p> : null}
        </div>
        <Sparkline data={series} width={88} height={32} className="shrink-0 opacity-80" />
      </div>
    </Link>
  );
}
