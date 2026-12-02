"use client";

import { useEffect, useState, type ReactNode } from "react";
import { Skeleton } from "@/components/ui/progress";
import { startMocks } from "@/lib/mock/browser";

function BootSkeleton() {
  return (
    <div className="mx-auto w-full max-w-[1120px] page-gutter py-8" aria-busy="true" aria-label="Starting the console">
      <Skeleton className="h-8 w-48" />
      <div className="mt-6 grid gap-4 sm:grid-cols-3">
        <Skeleton className="h-28" />
        <Skeleton className="h-28" />
        <Skeleton className="h-28" />
      </div>
      <Skeleton className="mt-6 h-48" />
    </div>
  );
}

/**
 * Mounted with `ssr: false`, so MSW is never part of the server bundle.
 */
export function MockBoot({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(false);

  useEffect(() => {
    void startMocks()
      .catch((error: unknown) => console.error("Mock API failed to start", error))
      .finally(() => setReady(true));
  }, []);

  if (!ready) return <BootSkeleton />;
  return <>{children}</>;
}
