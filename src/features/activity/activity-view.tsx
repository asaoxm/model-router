"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Button,
  Chip,
  DataList,
  EmptyState,
  Icon,
  IconButton,
  SegmentedButton,
  Select,
  StatusDot,
  Switch,
  TextField,
  Tooltip,
  useSnackbar,
  type Column,
} from "@/components/ui";
import { ErrorState } from "@/components/error-state";
import { HomeTabs } from "@/components/shell/home-tabs";
import { PageHeader } from "@/components/page-header";
import { useProviders, useRequests, type RequestFilters } from "@/lib/api/queries";
import { useDebouncedValue } from "@/lib/hooks/use-debounced-value";
import type { RequestLog } from "@/lib/api/schemas";
import { formatCost, formatLatency, formatNumber, formatTime, formatTokens } from "@/lib/utils/format";

function csvFor(rows: RequestLog[]): string {
  const escape = (value: string | number | boolean) => `"${String(value).replace(/"/g, '""')}"`;
  const header = ["time", "requested_model", "served_model", "provider", "latency_ms", "prompt_tokens", "completion_tokens", "cost_usd", "status", "retried"];
  const body = rows.map((row) =>
    [new Date(row.at).toISOString(), row.requestedModel, row.servedModel, row.providerName, row.latencyMs, row.promptTokens, row.completionTokens, row.costUsd, row.status, row.retried].map(escape).join(","),
  );
  return [header.join(","), ...body].join("\n");
}

export function ActivityView() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { show } = useSnackbar();
  const providers = useProviders();

  const [baseFilters, setBaseFilters] = useState({
    range: (searchParams.get("range") as RequestFilters["range"]) ?? "24h",
    status: (searchParams.get("status") as RequestFilters["status"]) ?? "",
    provider: searchParams.get("provider") ?? "",
  });
  const [live, setLive] = useState(false);
  const [modelQuery, setModelQuery] = useState(searchParams.get("model") ?? "");
  const debouncedModel = useDebouncedValue(modelQuery, 300);
  const filters = useMemo<RequestFilters>(
    () => ({ ...baseFilters, model: debouncedModel }),
    [baseFilters, debouncedModel],
  );

  useEffect(() => {
    const params = new URLSearchParams();
    if (filters.range !== "24h") params.set("range", filters.range);
    if (filters.status) params.set("status", filters.status);
    if (filters.model) params.set("model", filters.model);
    if (filters.provider) params.set("provider", filters.provider);
    const next = params.toString();
    router.replace(`/dashboard/activity${next ? `?${next}` : ""}`, { scroll: false });
  }, [filters, router]);

  const requests = useRequests(filters, live);
  const rows = useMemo(() => requests.data?.pages.flatMap((page) => page.items) ?? [], [requests.data]);
  const total = requests.data?.pages[0]?.total ?? 0;

  const exportCsv = useCallback(() => {
    if (rows.length === 0) return;
    const blob = new Blob([csvFor(rows)], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `modelrouter-activity-${new Date().toISOString().slice(0, 10)}.csv`;
    anchor.click();
    URL.revokeObjectURL(url);
    show({ message: `Exported ${formatNumber(rows.length)} requests` });
  }, [rows, show]);

  const columns: Column<RequestLog>[] = [
    {
      key: "time",
      header: "Time",
      width: "w-16",
      hideBelow: "sm",
      cell: (row) => (
        <Tooltip label={new Date(row.at).toLocaleString()}>
          <span className="type-body-medium tabular-nums text-on-surface-variant">{formatTime(row.at)}</span>
        </Tooltip>
      ),
    },
    {
      key: "model",
      header: "Model → served by",
      width: "flex-[2]",
      cell: (row) => (
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate type-body-medium text-on-surface">{row.requestedModel}</span>
          <span className="text-on-surface-variant">→</span>
          <span className="truncate type-body-medium text-on-surface">{row.servedModel}</span>
          {row.retried ? (
            <Tooltip label="Retried on another provider">
              <span className="text-warning">
                <Icon name="replay" size={16} label="Retried" />
              </span>
            </Tooltip>
          ) : null}
          <span className="hidden truncate type-label-medium text-on-surface-variant md:block">
            {row.providerName}
          </span>
        </div>
      ),
    },
    {
      key: "latency",
      header: "Latency",
      width: "w-20",
      align: "end",
      hideBelow: "sm",
      cell: (row) => <span className="type-body-medium tabular-nums text-on-surface-variant">{formatLatency(row.latencyMs)}</span>,
    },
    {
      key: "tokens",
      header: "Tokens",
      width: "w-16",
      align: "end",
      hideBelow: "md",
      cell: (row) => (
        <span className="type-body-medium tabular-nums text-on-surface-variant">
          {formatTokens(row.promptTokens + row.completionTokens)}
        </span>
      ),
    },
    {
      key: "cost",
      header: "Cost",
      width: "w-20",
      align: "end",
      cell: (row) => <span className="type-body-medium tabular-nums text-on-surface-variant">{formatCost(row.costUsd)}</span>,
    },
    {
      key: "status",
      header: "Status",
      width: "w-16",
      align: "end",
      cell: (row) => (
        <StatusDot
          tone={row.status === "ok" ? "success" : "error"}
          label={row.status === "ok" ? "OK" : "Failed"}
          className="justify-end"
        />
      ),
    },
  ];

  const activeFilters = filters.status || filters.model || filters.provider;

  return (
    <div>
      <HomeTabs />
      <PageHeader
        description="Every request the gateway handled, with the provider that answered."
        actions={
          <Button variant="outlined" size="sm" icon="download" onClick={exportCsv} disabled={rows.length === 0}>
            Export CSV
          </Button>
        }
      />

      <div className="mb-3 flex flex-wrap items-center gap-2">
        <SegmentedButton
          label="Time range"
          value={filters.range}
          onChange={(value) => setBaseFilters((prev) => ({ ...prev, range: value as RequestFilters["range"] }))}
          options={[
            { value: "1h", label: "1 h" },
            { value: "24h", label: "24 h" },
            { value: "7d", label: "7 d" },
          ]}
        />
        <Select
          label="Status"
          size="sm"
          value={filters.status || "all"}
          onValueChange={(value) => setBaseFilters((prev) => ({ ...prev, status: value === "all" ? "" : (value as "ok" | "error") }))}
          options={[
            { value: "all", label: "All statuses" },
            { value: "ok", label: "Succeeded" },
            { value: "error", label: "Failed" },
          ]}
        />
        <Select
          label="Provider"
          size="sm"
          value={filters.provider || "all"}
          onValueChange={(value) => setBaseFilters((prev) => ({ ...prev, provider: value === "all" ? "" : value }))}
          options={[
            { value: "all", label: "All providers" },
            ...(providers.data ?? []).map((provider) => ({ value: provider.id, label: provider.name })),
          ]}
        />
        <TextField
          label="Model"
          hideLabel
          placeholder="Filter by model"
          value={modelQuery}
          onChange={(event) => setModelQuery(event.target.value)}
          className="w-44"
        />
        <div className="ml-auto flex items-center gap-3">
          {activeFilters ? (
            <Chip
              selected={false}
              onRemove={() => {
                setModelQuery("");
                setBaseFilters((prev) => ({ ...prev, status: "", provider: "" }));
              }}
              icon="filter_alt"
            >
              {[
                filters.status === "ok" ? "Succeeded" : filters.status === "error" ? "Failed" : null,
                filters.model ? `“${filters.model}”` : null,
                filters.provider ? providers.data?.find((p) => p.id === filters.provider)?.name ?? filters.provider : null,
              ]
                .filter(Boolean)
                .join(" · ")}
            </Chip>
          ) : null}
          <Switch
            checked={live}
            onCheckedChange={setLive}
            label="Live"
            className="py-0"
          />
          <IconButton icon="refresh" label="Refresh" size="sm" onClick={() => void requests.refetch()} />
        </div>
      </div>

      {requests.isError ? (
        <ErrorState error={requests.error} onRetry={() => void requests.refetch()} title="Couldn't load activity" />
      ) : (
        <div className="rounded-card border border-outline-variant bg-surface-container-lowest">
          <DataList
            label="Requests"
            rows={rows}
            columns={columns}
            getRowKey={(row) => row.id}
            loading={requests.isLoading}
            onRowClick={(row) => router.push(`/dashboard/activity/${encodeURIComponent(row.id)}`)}
            onEndReached={() => {
              if (requests.hasNextPage && !requests.isFetchingNextPage) void requests.fetchNextPage();
            }}
            className="h-[calc(100dvh-280px)] min-h-[400px]"
            empty={
              <EmptyState
                icon="bolt"
                title="No requests yet"
                description="Send a message from the playground and it will show up here."
                action={
                  <Button onClick={() => router.push("/dashboard/playground")} icon="chat_bubble">
                    Open Playground
                  </Button>
                }
              />
            }
          />
        </div>
      )}

      <p className="mt-2 flex items-center gap-2 type-label-medium text-on-surface-variant">
        <span>{formatNumber(total)} requests in this range</span>
        {live ? (
          <span className="inline-flex items-center gap-1 text-success">
            <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-success" />
            Live
          </span>
        ) : null}
      </p>
    </div>
  );
}
