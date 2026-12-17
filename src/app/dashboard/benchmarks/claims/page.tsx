import { Suspense } from "react";
import type { Metadata } from "next";
import { Skeleton } from "@/components/ui";
import { ClaimsView } from "@/features/benchmarks/claims-view";

export const metadata: Metadata = { title: "Research claims" };

export default function ClaimsPage() {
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
      <ClaimsView />
    </Suspense>
  );
}
