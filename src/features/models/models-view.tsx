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
  SearchBar,
  Select,
  StatusDot,
  useSnackbar,
  type Column,
} from "@/components/ui";
import { ErrorState } from "@/components/error-state";
import { PageHeader } from "@/components/page-header";
import { useCatalogExport, useCatalogWorkflows, useModels, useProviders, useStatus, type ModelFilters } from "@/lib/api/queries";
import type { Capability, Model } from "@/lib/api/schemas";
import { USE_MOCKS } from "@/lib/api/client";
import { catalogFileName, catalogToWorkbook } from "@/lib/catalog-export";
import { XLSX_MIME } from "@/lib/xlsx";
import { useDebouncedValue } from "@/lib/hooks/use-debounced-value";
import { formatContext, formatNumber } from "@/lib/utils/format";
import { formatCatalogPrices, ModelDetail } from "./model-detail";
import { NewModels } from "./new-models";

const CAPABILITY_ICON: Record<Capability, { icon: string; label: string }> = {
  tools: { icon: "build", label: "Tools" },
  vision: { icon: "visibility", label: "Vision" },
  reasoning: { icon: "psychology", label: "Reasoning" },
  json: { icon: "data_object", label: "JSON" },
  embedding: { icon: "hub", label: "Embedding" },
};

const SORT_OPTIONS = [
  { value: "relevance", label: "Relevance" },
  { value: "price", label: "Price" },
  { value: "context", label: "Context" },
  { value: "newest", label: "Newest" },
];

function queryFor(filters: ModelFilters): string {
  const params = new URLSearchParams();
  if (filters.q) params.set("q", filters.q);
  if (filters.ready !== USE_MOCKS) params.set("ready", filters.ready ? "1" : "0");
  if (filters.free) params.set("free", "1");
  if (filters.tools) params.set("tools", "1");
  if (filters.vision) params.set("vision", "1");
  if (filters.reasoning) params.set("reasoning", "1");
  if (filters.provider) params.set("provider", filters.provider);
  if (filters.sort !== "relevance") params.set("sort", filters.sort);
  const value = params.toString();
  return value ? `?${value}` : "";
}

export function ModelsView() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const status = useStatus();
  const providers = useProviders();
  const exportCatalog = useCatalogExport();
  const workflows = useCatalogWorkflows();
  const { show } = useSnackbar();

  const filters = useMemo<ModelFilters>(() => {
    const get = (key: string) => searchParams.get(key);
    const sort = get("sort");
    return {
      q: get("q") ?? "",
      ready: get("ready") === null ? USE_MOCKS : get("ready") === "1",
      free: get("free") === "1",
      tools: get("tools") === "1",
      vision: get("vision") === "1",
      reasoning: get("reasoning") === "1",
      provider: get("provider") ?? "",
      sort: sort === "price" || sort === "context" || sort === "newest" ? sort : "relevance",
    };
  }, [searchParams]);

  const [query, setQuery] = useState(filters.q);
  const [urlQuery, setUrlQuery] = useState(filters.q);
  // Follow the URL when the user navigates back or opens a shared link.
  if (filters.q !== urlQuery) {
    setUrlQuery(filters.q);
    setQuery(filters.q);
  }
  const debouncedQuery = useDebouncedValue(query, 250);
  const modelParam = searchParams.get("model");

  const update = useCallback(
    (patch: Partial<ModelFilters>) => {
      router.replace(`/dashboard/models${queryFor({ ...filters, ...patch })}`);
    },
    [filters, router],
  );

  useEffect(() => {
    if (debouncedQuery !== filters.q) update({ q: debouncedQuery });
  }, [debouncedQuery, filters.q, update]);

  const models = useModels(filters);
  const rows = useMemo(() => models.data?.pages.flatMap((page) => page.items) ?? [], [models.data]);
  const total = models.data?.pages[0]?.total ?? 0;
  const catalogSize = status.data?.catalogSize ?? total;

  const columns: Column<Model>[] = [
    {
      key: "model",
      header: "Model",
      width: "flex-[2.4]",
      cell: (model) => (
        <div className="flex min-w-0 items-center gap-2">
          <StatusDot
            tone={model.ready ? "success" : "neutral"}
            label={model.ready ? "Ready" : model.providerCount ? "Unavailable" : "Catalog only"}
            className="hidden shrink-0 sm:inline-flex"
          />
          <div className="min-w-0">
            <p className="truncate type-body-medium text-on-surface">{model.name}</p>
            <p className="truncate type-label-medium text-on-surface-variant">{model.id}</p>
          </div>
          <div className="ml-1 hidden shrink-0 items-center gap-1 lg:flex">
            {model.capabilities.slice(0, 3).map((capability) => (
              <span key={capability} title={CAPABILITY_ICON[capability].label} className="text-on-surface-variant">
                <Icon name={CAPABILITY_ICON[capability].icon} size={16} label={CAPABILITY_ICON[capability].label} />
              </span>
            ))}
          </div>
        </div>
      ),
    },
    {
      key: "providers",
      header: "Providers",
      width: "w-24",
      align: "end",
      hideBelow: "sm",
      cell: (model) => <span className="type-body-medium text-on-surface-variant">{model.providerCount}</span>,
    },
    {
      key: "context",
      header: "Context",
      width: "w-24",
      align: "end",
      hideBelow: "md",
      cell: (model) => (
        <span className="type-body-medium text-on-surface-variant">{model.contextWindow ? formatContext(model.contextWindow) : "—"}</span>
      ),
    },
    {
      key: "price",
      header: "Price in / out",
      width: "w-36",
      align: "end",
      cell: (model) => (
        <span className="type-body-medium text-on-surface-variant">
          {formatCatalogPrices(model)}
        </span>
      ),
    },
    {
      key: "open",
      header: "",
      width: "w-10",
      align: "end",
      cell: (model) => (
        <IconButton
          icon="chevron_right"
          size="sm"
          label={`Open ${model.slug}`}
          onClick={(event) => {
            event.stopPropagation();
            router.replace(`/dashboard/models${queryFor(filters)}${queryFor(filters) ? "&" : "?"}model=${encodeURIComponent(model.id)}`);
          }}
        />
      ),
    },
  ];

  return (
    <div>
      <PageHeader
        description={
          filters.ready
            ? `${formatNumber(total)} models ready to use.`
            : `${formatNumber(total)} models in the catalog.`
        }
        actions={
          filters.ready ? (
            <Button variant="text" size="sm" onClick={() => update({ ready: false })}>
              Show all {formatNumber(catalogSize)}
            </Button>
          ) : (
            <Button variant="text" size="sm" onClick={() => update({ ready: true })}>
              Only ready to use
            </Button>
          )
        }
      />
      <NewModels />
      {workflows.data?.length ? (
        <details className="mb-3 rounded-lg border border-outline-variant px-3 py-2 type-body-medium">
          <summary className="cursor-pointer type-label-large text-primary">Catalog workflows</summary>
          <ul className="mt-2 space-y-2 text-on-surface-variant">
            {workflows.data.map((workflow) => (
              <li key={workflow.name}>
                <strong className="text-on-surface">{workflow.name}</strong> · {workflow.surface}
                <p>Planner {workflow.planner} · executor {workflow.executor}</p>
                {workflow.url && /^https?:\/\//i.test(workflow.url) ? (
                  <a className="text-primary underline" href={workflow.url} target="_blank" rel="noreferrer">Workflow documentation</a>
                ) : null}
              </li>
            ))}
          </ul>
        </details>
      ) : null}

      <div className="mb-3 flex flex-wrap items-center gap-2">
        <SearchBar
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onClear={() => {
            setQuery("");
            update({ q: "" });
          }}
          placeholder={`Search ${formatNumber(catalogSize)} models…`}
          aria-label="Search models"
          className="w-full min-w-0 flex-1 sm:min-w-52"
        />
        <Button
          variant="outlined"
          icon="download"
          className="ml-auto"
          loading={exportCatalog.isPending}
          onClick={() =>
            exportCatalog.mutate(undefined, {
              onSuccess: (payload) => {
                const blob = new Blob([catalogToWorkbook(payload)], { type: XLSX_MIME });
                const url = URL.createObjectURL(blob);
                const anchor = document.createElement("a");
                anchor.href = url;
                anchor.download = catalogFileName(payload, "xlsx");
                anchor.click();
                URL.revokeObjectURL(url);
                show({ message: `${payload.counts.models.toLocaleString()} models exported` });
              },
              onError: (error) => show({ message: error.message }),
            })
          }
        >
          Export catalog
        </Button>
      </div>

      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Chip selected={filters.ready} onClick={() => update({ ready: !filters.ready })}>
          Ready to use
        </Chip>
        <Chip selected={filters.free} onClick={() => update({ free: !filters.free })}>
          Free
        </Chip>
        <Chip selected={filters.tools} onClick={() => update({ tools: !filters.tools })}>
          Tools
        </Chip>
        <Chip selected={filters.vision} onClick={() => update({ vision: !filters.vision })}>
          Vision
        </Chip>
        <Chip selected={filters.reasoning} onClick={() => update({ reasoning: !filters.reasoning })}>
          Reasoning
        </Chip>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <Select
            label="Provider"
            size="sm"
            value={filters.provider || "all"}
            onValueChange={(value) => update({ provider: value === "all" ? "" : value })}
            options={[
              { value: "all", label: "All providers" },
              ...(providers.data ?? []).map((provider) => ({ value: provider.id, label: provider.name })),
            ]}
          />
          <Select
            label="Sort"
            size="sm"
            value={filters.sort}
            onValueChange={(value) => update({ sort: value as ModelFilters["sort"] })}
            options={SORT_OPTIONS}
          />
        </div>
      </div>

      {models.isError ? (
        <ErrorState error={models.error} onRetry={() => void models.refetch()} title="Couldn't load models" />
      ) : (
        <div className="rounded-card border border-outline-variant bg-surface-container-lowest">
          <DataList
            label="Models"
            rows={rows}
            columns={columns}
            getRowKey={(model) => model.id}
            loading={models.isLoading}
            onRowClick={(model) =>
              router.replace(`/dashboard/models${queryFor(filters)}${queryFor(filters) ? "&" : "?"}model=${encodeURIComponent(model.id)}`)
            }
            onEndReached={() => {
              if (models.hasNextPage && !models.isFetchingNextPage) void models.fetchNextPage();
            }}
            className="h-[calc(100dvh-320px)] min-h-[400px]"
            empty={
              <EmptyState
                icon="search_off"
                title="No models match"
                description={
                  filters.ready
                    ? "Try clearing a filter, or add a provider key to unlock more models."
                    : "Try a different search."
                }
                action={
                  <Button variant="tonal" onClick={() => router.replace("/dashboard/models")}>
                    Clear filters
                  </Button>
                }
              />
            }
          />
        </div>
      )}

      {rows.length > 0 && models.hasNextPage ? (
        <p className="mt-2 type-label-medium text-on-surface-variant">
          Scroll for more · {formatNumber(rows.length)} of {formatNumber(total)} loaded
        </p>
      ) : null}

      <ModelDetail
        modelId={modelParam}
        onClose={() =>
          router.replace(`/dashboard/models${queryFor(filters)}`)
        }
      />
    </div>
  );
}
