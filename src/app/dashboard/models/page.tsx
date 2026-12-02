import { Suspense } from "react";
import type { Metadata } from "next";
import { Skeleton } from "@/components/ui";
import { ModelsView } from "@/features/models/models-view";

export const metadata: Metadata = { title: "Models" };

export default function ModelsPage() {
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
      <ModelsView />
    </Suspense>
  );
}
