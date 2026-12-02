import { Suspense } from "react";
import type { Metadata } from "next";
import { Skeleton } from "@/components/ui";
import { ActivityView } from "@/features/activity/activity-view";

export const metadata: Metadata = { title: "Activity" };

export default function ActivityPage() {
  return (
    <Suspense
      fallback={
        <div className="space-y-3">
          <Skeleton className="h-8 w-56" />
          <Skeleton className="h-10" />
          <Skeleton className="h-[420px]" />
        </div>
      }
    >
      <ActivityView />
    </Suspense>
  );
}
