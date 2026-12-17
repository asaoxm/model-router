import { Suspense } from "react";
import type { Metadata } from "next";
import { Skeleton } from "@/components/ui";
import { BenchmarksView } from "@/features/benchmarks/benchmarks-view";

export const metadata: Metadata = { title: "Benchmarks" };

export default function BenchmarksPage() {
  return (
    <Suspense
      fallback={
        <div className="space-y-3">
          <Skeleton className="h-8 w-56" />
          <Skeleton className="h-12" />
          <Skeleton className="h-[420px]" />
        </div>
      }
    >
      <BenchmarksView />
    </Suspense>
  );
}
