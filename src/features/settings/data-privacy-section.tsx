"use client";

import { useState } from "react";
import { Button, Card, Dialog, Select, Skeleton, Switch, useSnackbar } from "@/components/ui";
import { ErrorState } from "@/components/error-state";
import { useCatalogExport, useDeleteRequests, useSettings, useUpdateSettings } from "@/lib/api/queries";
import type { Settings } from "@/lib/api/schemas";
import { catalogFileName, catalogToCsv, catalogToWorkbook } from "@/lib/catalog-export";
import { XLSX_MIME } from "@/lib/xlsx";

type CatalogFormat = "json" | "csv" | "xlsx";

const CATALOG_FORMATS: Array<{ value: CatalogFormat; label: string }> = [
  { value: "xlsx", label: "Excel (XLSX)" },
  { value: "csv", label: "CSV" },
  { value: "json", label: "JSON" },
];

function downloadFile(filename: string, content: BlobPart, type: string): void {
  const blob = new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}

function downloadJson(filename: string, payload: unknown): void {
  downloadFile(filename, JSON.stringify(payload, null, 2), "application/json");
}

export function DataPrivacySection() {
  const settings = useSettings();
  const update = useUpdateSettings();
  const deleteRequests = useDeleteRequests();
  const exportCatalog = useCatalogExport();
  const { show } = useSnackbar();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [catalogFormat, setCatalogFormat] = useState<CatalogFormat>("xlsx");

  if (settings.isError) {
    return <ErrorState error={settings.error} onRetry={() => void settings.refetch()} />;
  }
  if (settings.isLoading || !settings.data) {
    return (
      <div className="space-y-3">
        <Skeleton className="h-32" />
        <Skeleton className="h-24" />
      </div>
    );
  }

  const data = settings.data;

  const save = (patch: Partial<Settings>, message: string) => {
    const previous = data;
    update.mutate(patch, {
      onSuccess: () =>
        show({
          message,
          actionLabel: "Undo",
          onAction: () =>
            update.mutate(
              {
                keepRequestLog: previous.keepRequestLog,
                storePrompts: previous.storePrompts,
                retentionDays: previous.retentionDays,
              },
              { onSuccess: () => show({ message: "Reverted" }) },
            ),
          duration: 6,
        }),
      onError: (error) => show({ message: error.message }),
    });
  };

  const exportData = () => {
    const payload = {
      exportedAt: new Date().toISOString(),
      note: "Prompts and responses are only included when prompt storage is on.",
      settings: data,
    };
    downloadJson(`modelrouter-settings-${new Date().toISOString().slice(0, 10)}.json`, payload);
    show({ message: "Settings exported" });
  };

  const exportCompleteCatalog = () => {
    exportCatalog.mutate(undefined, {
      onSuccess: (payload) => {
        const base = catalogFileName(payload, catalogFormat);
        if (catalogFormat === "csv") {
          downloadFile(base, catalogToCsv(payload), "text/csv;charset=utf-8");
        } else if (catalogFormat === "xlsx") {
          downloadFile(base, catalogToWorkbook(payload), XLSX_MIME);
        } else {
          downloadFile(base, JSON.stringify(payload, null, 2), "application/json");
        }
        show({
          message: `${payload.counts.models.toLocaleString()} models and ${payload.counts.endpoints.toLocaleString()} provider options exported`,
        });
      },
      onError: (error) => show({ message: error.message }),
    });
  };

  return (
    <div className="space-y-4">
      <div>
        <h2 className="type-title-large text-on-surface">Data & privacy</h2>
        <p className="mt-1 type-body-medium text-on-surface-variant">
          You decide what the gateway remembers. Metadata is kept by default; message content is not.
        </p>
      </div>

      <Card>
        <Switch
          checked={data.keepRequestLog}
          onCheckedChange={(checked) => save({ keepRequestLog: checked }, checked ? "Request log on" : "Request log off")}
          label="Keep a request log"
          description="Time, model, provider, latency, tokens, and cost for every request."
        />
        <div className="border-t border-outline-variant/60" />
        <Switch
          checked={data.storePrompts}
          onCheckedChange={(checked) =>
            save({ storePrompts: checked }, checked ? "Prompt storage on" : "Prompt storage off")
          }
          label="Save prompts and responses"
          description="Off by default. Useful if you plan to build a routing dataset, but it stores user content."
        />
        <div className="border-t border-outline-variant/60" />
        <div className="flex flex-wrap items-center justify-between gap-3 py-3">
          <div>
            <p className="type-body-large text-on-surface">Keep logs for</p>
            <p className="type-body-medium text-on-surface-variant">Older entries are removed automatically.</p>
          </div>
          <Select
            label="Retention"
            value={data.retentionDays === null ? "forever" : String(data.retentionDays)}
            onValueChange={(value) =>
              save(
                { retentionDays: value === "forever" ? null : (Number(value) as 7 | 30 | 90) },
                "Retention updated",
              )
            }
            options={[
              { value: "7", label: "7 days" },
              { value: "30", label: "30 days" },
              { value: "90", label: "90 days" },
              { value: "forever", label: "Forever" },
            ]}
            className="min-w-36"
          />
        </div>
      </Card>

      <Card>
        <h3 className="type-title-medium text-on-surface">Your data</h3>
        <p className="mt-0.5 type-body-medium text-on-surface-variant">
          Export settings or every model in the catalog as Excel, CSV or JSON, or delete every stored request.
        </p>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <Button variant="outlined" icon="download" onClick={exportData}>
            Export data
          </Button>
          <Select
            label="Catalog format"
            size="sm"
            value={catalogFormat}
            onValueChange={(value) => setCatalogFormat(value as CatalogFormat)}
            options={CATALOG_FORMATS}
            className="min-w-28"
          />
          <Button
            variant="outlined"
            icon="download"
            loading={exportCatalog.isPending}
            onClick={exportCompleteCatalog}
          >
            Export catalog
          </Button>
          <Button variant="text" icon="delete" className="text-error" onClick={() => setConfirmDelete(true)}>
            Delete all logs
          </Button>
        </div>
        <p className="mt-2 type-label-medium text-on-surface-variant">
          The export includes every model, its provider options, prices and limits. Excel adds a sheet per view; CSV writes
          one row per provider option with the model columns repeated.
        </p>
      </Card>

      <Dialog
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        title="Delete all logs?"
        description="Every stored request, including prompts and responses if they were saved, is removed. This cannot be undone."
        footer={
          <>
            <Button variant="text" onClick={() => setConfirmDelete(false)}>
              Cancel
            </Button>
            <Button
              variant="danger"
              loading={deleteRequests.isPending}
              onClick={() =>
                deleteRequests.mutate(undefined, {
                  onSuccess: () => {
                    setConfirmDelete(false);
                    show({ message: "All logs deleted" });
                  },
                  onError: (error) => show({ message: error.message }),
                })
              }
            >
              Delete logs
            </Button>
          </>
        }
      >
        <p className="type-body-medium text-on-surface-variant">
          Settings and provider keys are kept. Only the request log is cleared.
        </p>
      </Dialog>
    </div>
  );
}
