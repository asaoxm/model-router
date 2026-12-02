"use client";

import Link from "next/link";
import { BrandMark } from "@/components/brand-mark";
import { Button, Card, Icon, Skeleton, StatusDot, useSnackbar } from "@/components/ui";
import { ErrorState } from "@/components/error-state";
import { useRefreshCatalog, useStatus } from "@/lib/api/queries";
import { formatDate } from "@/lib/utils/format";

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
            <p className="type-title-medium text-on-surface">ModelRouter</p>
            <StatusDot tone="success" label="Running" />
          </div>
        </div>

        <div className="mt-4 divide-y divide-outline-variant/60">
          <Row label="Console version" value={data.version} />
          <Row label="Runtime" value={worker ? "Cloudflare Worker" : "Local"} />
          <Row label="Catalog" value={`${data.catalogVersion} · ${data.catalogSize} models`} />
          <Row label="Catalog updated" value={formatDate(data.catalogUpdatedAt)} />
          <Row label="Admin routes" value={data.authRequired ? "Protected" : "Local, no sign-in"} />
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-2">
          <Button
            variant="outlined"
            icon="refresh"
            loading={refresh.isPending}
            disabled={worker}
            onClick={() =>
              refresh.mutate(undefined, {
                onSuccess: (result) => show({ message: `Catalog refreshed · ${result.size} models` }),
                onError: (error) => show({ message: error.message }),
              })
            }
          >
            Refresh catalog
          </Button>
          {worker ? (
            <p className="type-label-medium text-on-surface-variant">Updated by your deploy on Workers.</p>
          ) : null}
        </div>
      </Card>

    </div>
  );
}
