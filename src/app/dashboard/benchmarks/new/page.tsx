import { Suspense } from "react";
import type { Metadata } from "next";
import { Skeleton } from "@/components/ui";
import { BenchmarkWizard } from "@/features/benchmarks/benchmark-wizard";

export const metadata: Metadata = { title: "New benchmark" };

export default function NewBenchmarkPage() {
  return (
    <Suspense
      fallback={
        <div className="mx-auto max-w-[760px] space-y-3">
          <Skeleton className="h-8 w-56" />
          <Skeleton className="h-12" />
          <Skeleton className="h-72" />
        </div>
      }
    >
      <BenchmarkWizard />
    </Suspense>
  );
}
