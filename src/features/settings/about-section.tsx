"use client";

import Link from "next/link";
import { BrandMark } from "@/components/brand-mark";
import { Button, Card, Icon, Skeleton, StatusDot, useSnackbar } from "@/components/ui";
import { ErrorState } from "@/components/error-state";
import { useRefreshCatalog, useStatus } from "@/lib/api/queries";

function formatCatalogDate(timestamp: number): string {
  return new Intl.DateTimeFormat("en-GB", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  }).format(new Date(timestamp));
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 py-2.5">
      <span className="type-body-medium text-on-surface-variant">{label}</span>
      <span className="type-body-medium text-on-surface">{value}</span>
    </div>
  );
}

export function AboutSection() {
  const status = useStatus();
  const refresh = useRefreshCatalog();
  const { show } = useSnackbar();

  if (status.isError) {
    return <ErrorState error={status.error} onRetry={() => void status.refetch()} />;
  }
  if (status.isLoading || !status.data) {
    return <Skeleton className="h-64" />;
  }

  const data = status.data;
  const worker = data.runtime === "worker";

  return (
    <div className="space-y-4">
      <div>
        <h2 className="type-title-large text-on-surface">About</h2>
        <p className="mt-1 type-body-medium text-on-surface-variant">
          Build and catalog information for this gateway.
        </p>
      </div>

      <Card>
        <div className="flex items-center gap-3">
          <BrandMark className="h-11 w-11 rounded-2xl" />
          <div>
            <p className="type-title-medium text-on-surface">Adaptive ModelPilot</p>
            <StatusDot tone="success" label="Running" />
          </div>
        </div>

        <div className="mt-4 divide-y divide-outline-variant/60">
          <Row label="Console version" value={data.version} />
          <Row label="Runtime" value={worker ? "Workers" : "Local"} />
          <Row label="Catalog" value={`${data.catalogVersion} · ${data.catalogSize} models`} />
          <Row label="Catalog updated" value={formatCatalogDate(data.catalogUpdatedAt)} />
          <Row label="Admin routes" value={data.authRequired ? "Protected" : "Local, no sign-in"} />
        </div>

        {!worker ? (
          <div className="mt-4 flex flex-wrap items-center gap-2">
            <Button
              variant="outlined"
              icon="refresh"
              loading={refresh.isPending}
              onClick={() =>
                refresh.mutate(undefined, {
                  onSuccess: (result) => show({ message: `Catalog refreshed · ${result.size} models` }),
                  onError: (error) => show({ message: error.message }),
                })
              }
            >
              Refresh catalog
            </Button>
          </div>
        ) : null}
      </Card>

    </div>
  );
}
