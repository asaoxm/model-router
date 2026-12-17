"use client";

import { Button, Icon } from "@/components/ui";
import { ApiError } from "@/lib/api/client";

export function ErrorState({
  error,
  onRetry,
  title = "Something went wrong",
}: {
  error: unknown;
  onRetry?: () => void;
  title?: string;
}) {
  const message =
    error instanceof ApiError || error instanceof Error ? error.message : "The gateway returned an unexpected response.";

  return (
    <div role="alert" className="flex flex-wrap items-center gap-3 rounded-card bg-error-container px-4 py-3 text-on-error-container">
      <Icon name="error" size={20} />
      <div className="min-w-0 flex-1">
        <p className="type-title-medium">{title}</p>
        <p className="type-body-medium opacity-90">{message}</p>
      </div>
      {onRetry ? (
        <Button variant="text" size="sm" className="text-on-error-container" onClick={onRetry}>
          Retry
        </Button>
      ) : null}
    </div>
  );
}
