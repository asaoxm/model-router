"use client";

import {
  Badge,
  Button,
  Card,
  CodeBlock,
  Dialog,
  Icon,
  Skeleton,
  StatusDot,
  TextField,
  useSnackbar,
} from "@/components/ui";
import { ErrorState } from "@/components/error-state";
import {
  useLocalRuntimes,
  useProviders,
  useSaveProviderKey,
  useStatus,
  useTestProvider,
} from "@/lib/api/queries";
import type { Provider } from "@/lib/api/schemas";
import { useState } from "react";

function toneFor(provider: Provider) {
  if (provider.keySet && provider.status === "ready") return "success" as const;
  if (provider.status === "degraded") return "warning" as const;
  if (provider.status === "paused") return "error" as const;
  return "neutral" as const;
}

function statusLabel(provider: Provider) {
  if (provider.status === "degraded") return "Degraded";
  if (provider.status === "paused") return "Failing";
  if (provider.keySet) return "Ready";
  return "No key";
}

export function ProvidersSection() {
  const status = useStatus();
  const providers = useProviders();
  const runtimes = useLocalRuntimes();
  const saveKey = useSaveProviderKey();
  const testProvider = useTestProvider();
  const { show } = useSnackbar();

  const worker = status.data?.runtime === "worker";
  const [target, setTarget] = useState<Provider | null>(null);
  const [key, setKey] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [results, setResults] = useState<Record<string, string>>({});

  const cloud = (providers.data ?? []).filter((provider) => provider.kind === "cloud");
  const local = (providers.data ?? []).filter((provider) => provider.kind === "local");
  const detected = (runtimes.data ?? []).filter((runtime) => runtime.detected);

  const copy = async (value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      show({ message: "Command copied" });
    } catch {
      show({ message: "Copy failed. Select the text instead." });
    }
  };

  const test = (provider: Provider) => {
    testProvider.mutate(provider.id, {
      onSuccess: (result) =>
        setResults((current) => ({ ...current, [provider.id]: `${result.message} ${result.latencyMs} ms` })),
      onError: (mutationError) =>
        setResults((current) => ({ ...current, [provider.id]: mutationError.message })),
    });
  };

  return (
    <div className="space-y-4">
      <div>
        <h2 className="type-title-large text-on-surface">Providers</h2>
        <p className="mt-1 type-body-medium text-on-surface-variant">
          {worker
            ? "On Workers, provider keys live in Worker secrets, not in the database. Access keys are separate: the database keeps only their hashes."
            : "Keys are stored on this computer and never shown again."}
        </p>
      </div>

      {worker ? (
        <div className="rounded-card bg-secondary-container p-4 text-on-secondary-container">
          <div className="flex items-center gap-2">
            <Icon name="cloud" size={20} />
            <p className="type-title-medium">Workers</p>
          </div>
          <p className="mt-1 type-body-medium">
            Run the command shown under a provider and paste its key when asked. It takes effect without another
            deploy. The console shows status only.
          </p>
        </div>
      ) : null}

      <Card padded={false}>
        {providers.isError ? (
          <div className="p-4">
            <ErrorState error={providers.error} onRetry={() => void providers.refetch()} />
          </div>
        ) : providers.isLoading ? (
          <div className="space-y-2 p-4">
            <Skeleton className="h-12" />
            <Skeleton className="h-12" />
            <Skeleton className="h-12" />
          </div>
        ) : (
          <ul className="divide-y divide-outline-variant/60">
            {cloud.map((provider) => (
              <li key={provider.id} className="px-4 py-3">
                <div className="flex flex-wrap items-center gap-2">
                  <StatusDot tone={toneFor(provider)} label={statusLabel(provider)} />
                  <span className="type-body-medium text-on-surface">{provider.name}</span>
                  <span className="type-label-medium text-on-surface-variant">{provider.modelCount} models</span>
                  {provider.keySet ? (
                    <span className="inline-flex items-center gap-1 type-label-medium text-on-surface-variant">
                      <Icon name="lock" size={14} />
                      Key set{provider.keyTail ? ` · ${provider.keyTail}` : ""}
                    </span>
                  ) : null}
                  <div className="ml-auto flex flex-wrap items-center gap-1">
                    <Button
                      size="sm"
                      variant="text"
                      loading={testProvider.isPending && testProvider.variables === provider.id}
                      onClick={() => test(provider)}
                    >
                      Test connection
                    </Button>
                    {!provider.keySet && !worker ? (
                      <Button
                        size="sm"
                        variant="outlined"
                        onClick={() => {
                          setTarget(provider);
                          setKey("");
                          setError(null);
                        }}
                      >
                        Add key
                      </Button>
                    ) : null}
                  </div>
                </div>
                {worker && !provider.keySet && provider.secretName ? (
                  <div className="mt-2 flex items-center gap-2">
                    <code className="min-w-0 flex-1 truncate rounded bg-surface-container-high px-2 py-1 font-mono text-[12px] text-on-surface-variant">
                      wrangler secret put {provider.secretName}
                    </code>
                    <Button size="sm" variant="text" icon="content_copy" onClick={() => void copy(`wrangler secret put ${provider.secretName}`)}>
                      Copy
                    </Button>
                  </div>
                ) : null}
                {provider.health && provider.health.label !== "healthy" ? (
                  <p className="mt-1 type-label-medium text-on-surface-variant">{provider.health.summary}</p>
                ) : null}
                {results[provider.id] ? (
                  <p className="mt-1 flex items-center gap-1 type-label-medium text-success">
                    <Icon name="check_circle" size={14} />
                    {results[provider.id]}
                  </p>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="type-title-medium text-on-surface">On this computer</h3>
            <p className="mt-0.5 type-body-medium text-on-surface-variant">Runtimes found by scanning localhost.</p>
          </div>
          <Badge tone="success">{detected.length} found</Badge>
        </div>

        {runtimes.isLoading ? (
          <Skeleton className="mt-3 h-16" />
        ) : (
          <ul className="mt-3 divide-y divide-outline-variant/60">
            {(runtimes.data ?? []).map((runtime) => (
              <li key={runtime.id} className="flex flex-wrap items-center gap-2 py-3">
                <StatusDot
                  tone={runtime.detected ? "success" : "neutral"}
                  label={runtime.detected ? "Running" : "Not found"}
                />
                <span className="type-body-medium text-on-surface">{runtime.name}</span>
                <span className="type-label-medium text-on-surface-variant">
                  {runtime.detected ? `${runtime.modelCount} models` : "No local runtime detected"}
                </span>
                <code className="ml-auto font-mono text-[12px] text-on-surface-variant">{runtime.baseUrl}</code>
              </li>
            ))}
          </ul>
        )}

        <div className="mt-3">
          <p className="mb-1 type-label-medium text-on-surface-variant">Local provider entries</p>
          <ul className="divide-y divide-outline-variant/60">
            {local.slice(0, 4).map((provider) => (
              <li key={provider.id} className="flex items-center gap-2 py-2">
                <StatusDot tone={toneFor(provider)} label={statusLabel(provider)} />
                <span className="type-body-medium text-on-surface">{provider.name}</span>
                <span className="ml-auto type-label-medium text-on-surface-variant">{provider.modelCount} models</span>
              </li>
            ))}
          </ul>
        </div>
      </Card>

      <Dialog
        open={Boolean(target)}
        onOpenChange={(open) => !open && setTarget(null)}
        title={`Add a key for ${target?.name ?? "provider"}`}
        description="Stored write-only. The console only keeps the last four characters."
        footer={
          <>
            <Button variant="text" onClick={() => setTarget(null)}>
              Cancel
            </Button>
            <Button
              loading={saveKey.isPending}
              onClick={() => {
                if (!target) return;
                if (key.trim().length < 8) {
                  setError("Enter a key with at least 8 characters.");
                  return;
                }
                saveKey.mutate(
                  { id: target.id, key: key.trim() },
                  {
                    onSuccess: () => {
                      show({ message: `${target.name} key saved` });
                      setTarget(null);
                    },
                    onError: (mutationError) => setError(mutationError.message),
                  },
                );
              }}
            >
              Save key
            </Button>
          </>
        }
      >
        <TextField
          label="API key"
          type="password"
          autoComplete="off"
          value={key}
          error={error ?? undefined}
          onChange={(event) => setKey(event.target.value)}
          placeholder="sk-…"
          helper="Never displayed again after saving."
        />
      </Dialog>

      {worker ? (
        <Card variant="outlined">
          <h3 className="type-title-medium text-on-surface">Example secret</h3>
          <div className="mt-2">
            <CodeBlock code="wrangler secret put OPENAI_API_KEY" language="bash" />
          </div>
        </Card>
      ) : null}
    </div>
  );
}
