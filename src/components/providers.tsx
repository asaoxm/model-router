"use client";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import dynamic from "next/dynamic";
import { useState, type ReactNode } from "react";
import { ThemeProvider } from "@/lib/theme/theme-provider";
import { SnackbarProvider, TooltipProvider } from "@/components/ui";
import { Skeleton } from "@/components/ui/progress";
import { USE_MOCKS } from "@/lib/api/client";

const MockBoot = dynamic(() => import("@/components/mock-boot").then((mod) => mod.MockBoot), {
  ssr: false,
  loading: () => (
    <div className="mx-auto w-full max-w-[1120px] page-gutter py-8" aria-busy="true">
      <Skeleton className="h-8 w-48" />
      <Skeleton className="mt-6 h-40" />
    </div>
  ),
});

export function Providers({ children }: { children: ReactNode }) {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            staleTime: 15_000,
            gcTime: 5 * 60_000,
            refetchOnWindowFocus: false,
            retry: false,
          },
        },
      }),
  );

  return (
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <TooltipProvider delayDuration={400} skipDelayDuration={200}>
          <SnackbarProvider>{USE_MOCKS ? <MockBoot>{children}</MockBoot> : children}</SnackbarProvider>
        </TooltipProvider>
      </ThemeProvider>
    </QueryClientProvider>
  );
}
