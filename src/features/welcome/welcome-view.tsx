"use client";

import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import {
  Button,
  Card,
  Chip,
  Dialog,
  Icon,
  SearchBar,
  Skeleton,
  StatusDot,
  Stepper,
  TextField,
  useSnackbar,
} from "@/components/ui";
import { streamChat } from "@/lib/api/chat";
import { apiGet } from "@/lib/api/client";
import {
  useLocalRuntimes,
  useProviders,
  useSavePolicy,
  useSaveProviderKey,
  useStatus,
} from "@/lib/api/queries";
import { requestSchema, type Preset, type Provider } from "@/lib/api/schemas";
import { defaultPolicy } from "@/lib/routing/plan";
import { cn } from "@/lib/utils/cn";
import { formatCost, formatLatency } from "@/lib/utils/format";

const STEPS = ["Add a provider", "Choose a routing style", "Send a test message"];

const STYLES: Array<{ id: Preset; label: string; icon: string; description: string }> = [
  { id: "balanced", label: "Balanced", icon: "balance", description: "Good quality and cost for most requests." },
  { id: "cheapest", label: "Cheapest", icon: "savings", description: "Always pick the lowest price per token." },
  { id: "fastest", label: "Fastest", icon: "bolt", description: "Prefer the provider with the shortest latency." },
  {
    id: "best_quality",
    label: "Best quality",
    icon: "workspace_premium",
    description: "Send every request to the largest model available.",
  },
];

interface TestResult {
  model: string;
  provider: string;
  latencyMs: number;
  costUsd: number;
}

export function WelcomeView() {
  const router = useRouter();
  const { show } = useSnackbar();
  const [step, setStep] = useState(0);

  return (
    <div className="mx-auto max-w-[720px] pb-10">
      <div className="mb-6">
        <h2 className="type-headline-small text-on-surface">Let’s get you set up</h2>
        <p className="mt-1 type-body-medium text-on-surface-variant">
          Three steps, about two minutes. You can change all of this later.
        </p>
        <Stepper steps={STEPS} current={step} className="mt-5 justify-start" />
      </div>

      {step === 0 ? <ProviderStep onNext={() => setStep(1)} /> : null}
      {step === 1 ? <StyleStep onBack={() => setStep(0)} onNext={() => setStep(2)} /> : null}
      {step === 2 ? <TestStep onBack={() => setStep(1)} onDone={() => router.push("/dashboard")} /> : null}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Step 1                                                              */
/* ------------------------------------------------------------------ */

function ProviderStep({ onNext }: { onNext: () => void }) {
  const providers = useProviders();
  const runtimes = useLocalRuntimes();
  const saveKey = useSaveProviderKey();
  const { show } = useSnackbar();
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<Provider | null>(null);
  const [key, setKey] = useState("");
  const [error, setError] = useState<string | null>(null);

  const detected = runtimes.data?.filter((runtime) => runtime.detected) ?? [];
  const cloud = (providers.data ?? []).filter(
    (provider) =>
      provider.kind === "cloud" &&
      (query.trim() === "" || provider.name.toLowerCase().includes(query.trim().toLowerCase())),
  );

  const submit = () => {
    if (!selected) return;
    if (key.trim().length < 8) {
      setError("Enter a key with at least 8 characters.");
      return;
    }
    saveKey.mutate(
      { id: selected.id, key: key.trim() },
      {
        onSuccess: () => {
          show({ message: `${selected.name} key saved` });
          setSelected(null);
          setKey("");
          setError(null);
        },
        onError: (mutationError) => setError(mutationError.message),
      },
    );
  };

  return (
    <div className="space-y-4">
      <Card>
        <h3 className="type-title-medium text-on-surface">On this computer</h3>
        <p className="mt-0.5 type-body-medium text-on-surface-variant">
          We looked for local runtimes you can use without a key.
        </p>
        {runtimes.isLoading ? (
          <Skeleton className="mt-3 h-10" />
        ) : detected.length > 0 ? (
          <div className="mt-3 flex flex-wrap gap-2">
            {detected.map((runtime) => (
              <Chip key={runtime.id} variant="assist" icon="check_circle">
                {runtime.name} found · {runtime.modelCount} models
              </Chip>
            ))}
          </div>
        ) : (
          <p className="mt-3 type-body-medium text-on-surface-variant">
            No local runtime responded. You can still add a cloud provider below.
          </p>
        )}
      </Card>

      <Card>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="type-title-medium text-on-surface">Add a provider</h3>
          <span className="type-label-medium text-on-surface-variant">Keys are write-only</span>
        </div>
        <SearchBar
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onClear={() => setQuery("")}
          placeholder="Search providers"
          aria-label="Search providers"
          className="mt-3"
        />
        <ul className="m3-scroll mt-3 max-h-72 divide-y divide-outline-variant/60 overflow-y-auto">
          {providers.isLoading ? (
            <li className="py-3">
              <Skeleton className="h-8" />
            </li>
          ) : (
            cloud.map((provider) => (
              <li key={provider.id} className="flex items-center gap-3 py-2.5">
                <StatusDot
                  tone={provider.keySet ? "success" : provider.status === "missing_key" ? "neutral" : "warning"}
                  label={provider.keySet ? "Ready" : "No key"}
                />
                <span className="type-body-medium text-on-surface">{provider.name}</span>
                <span className="ml-auto">
                  {provider.keySet ? (
                    <span className="inline-flex items-center gap-1 type-label-medium text-on-surface-variant">
                      <Icon name="lock" size={16} />
                      Key set
                    </span>
                  ) : (
                    <Button
                      size="sm"
                      variant="outlined"
                      onClick={() => {
                        setSelected(provider);
                        setKey("");
                        setError(null);
                      }}
                    >
                      Add key
                    </Button>
                  )}
                </span>
              </li>
            ))
          )}
        </ul>
      </Card>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <Button variant="text" onClick={onNext}>
          {detected.length > 0 ? "Skip for now" : "I'll do this later"}
        </Button>
        <Button onClick={onNext} trailingIcon="arrow_forward">
          Continue
        </Button>
      </div>

      <Dialog
        open={Boolean(selected)}
        onOpenChange={(open) => !open && setSelected(null)}
        title={`Add a key for ${selected?.name ?? "provider"}`}
        description="The key is stored on the gateway and never shown again."
        footer={
          <>
            <Button variant="text" onClick={() => setSelected(null)}>
              Cancel
            </Button>
            <Button loading={saveKey.isPending} onClick={submit}>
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
          helper="You will only see the last four characters after saving."
        />
      </Dialog>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Step 2                                                              */
/* ------------------------------------------------------------------ */

function StyleStep({ onBack, onNext }: { onBack: () => void; onNext: () => void }) {
  const savePolicy = useSavePolicy();
  const { show } = useSnackbar();
  const [preset, setPreset] = useState<Preset>("balanced");

  const choose = () => {
    const policy = { ...defaultPolicy(), preset };
    savePolicy.mutate(policy, {
      onSuccess: () => {
        show({ message: `Routing set to ${STYLES.find((style) => style.id === preset)?.label ?? preset}` });
        onNext();
      },
      onError: (error) => show({ message: error.message }),
    });
  };

  return (
    <div className="space-y-4">
      <p className="type-body-large text-on-surface">How should requests be handled by default?</p>
      <div className="grid gap-3 sm:grid-cols-2">
        {STYLES.map((style) => {
          const active = style.id === preset;
          return (
            <button
              key={style.id}
              type="button"
              aria-pressed={active}
              onClick={() => setPreset(style.id)}
              className={cn(
                "rounded-card border p-4 text-left transition-colors",
                active
                  ? "border-primary bg-secondary-container"
                  : "border-outline-variant bg-surface-container-low hover:bg-surface-container-high",
              )}
            >
              <div className="flex items-center gap-2">
                <Icon name={style.icon} size={22} className={active ? "text-on-secondary-container" : "text-on-surface-variant"} />
                <span className="type-title-medium text-on-surface">{style.label}</span>
                {active ? <Icon name="check_circle" size={18} className="ml-auto text-primary" /> : null}
              </div>
              <p className="mt-2 type-body-medium text-on-surface-variant">{style.description}</p>
            </button>
          );
        })}
      </div>
      <div className="flex items-center justify-between">
        <Button variant="text" icon="arrow_back" onClick={onBack}>
          Back
        </Button>
        <Button onClick={choose} loading={savePolicy.isPending} trailingIcon="arrow_forward">
          Continue
        </Button>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Step 3                                                              */
/* ------------------------------------------------------------------ */

function TestStep({ onBack, onDone }: { onBack: () => void; onDone: () => void }) {
  const status = useStatus();
  const [text, setText] = useState("");
  const [streaming, setStreaming] = useState(false);
  const [result, setResult] = useState<TestResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);

  const send = async () => {
    setStreaming(true);
    setText("");
    setResult(null);
    setError(null);
    const controller = new AbortController();
    abort.current = controller;
    try {
      const response = await streamChat({
        model: "auto",
        messages: [{ role: "user", content: "Say hello" }],
        signal: controller.signal,
        onToken: (token) => setText((current) => current + token),
      });
      if (response.generationId) {
        try {
          const detail = await apiGet(`/requests/${encodeURIComponent(response.generationId)}`, requestSchema);
          setResult({
            model: detail.servedModel,
            provider: detail.providerName,
            latencyMs: detail.latencyMs,
            costUsd: detail.costUsd,
          });
        } catch {
          // The reply still counts as a success even if the trace is missing.
        }
      }
    } catch (sendError) {
      if ((sendError as Error).name !== "AbortError") setError("The gateway did not answer. Try again.");
    } finally {
      setStreaming(false);
      abort.current = null;
    }
  };

  return (
    <div className="space-y-4">
      <Card>
        <div className="flex items-start gap-3">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-primary-container text-on-primary-container">
            <Icon name="person" size={20} />
          </div>
          <div>
            <p className="type-label-medium text-on-surface-variant">You</p>
            <p className="type-body-large text-on-surface">Say hello</p>
          </div>
        </div>

        <div className="mt-4 flex items-start gap-3 border-t border-outline-variant/60 pt-4">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-surface-container-high text-on-surface-variant">
            <Icon name="auto_awesome" size={20} />
          </div>
          <div className="min-w-0">
            <p className="type-label-medium text-on-surface-variant">Adaptive ModelPilot</p>
            <div aria-live="polite" className="min-h-12 type-body-large text-on-surface">
              {text || (streaming ? "Thinking…" : <span className="text-on-surface-variant">The reply appears here.</span>)}
              {streaming ? <span className="ml-0.5 inline-block h-4 w-0.5 animate-pulse bg-primary align-middle" /> : null}
            </div>
            {result ? (
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <Chip variant="assist" icon="check_circle" className="pointer-events-none">
                  {result.model} · {result.provider} · {formatLatency(result.latencyMs)} ·{" "}
                  {formatCost(result.costUsd)}
                </Chip>
              </div>
            ) : null}
            {error ? <p className="mt-2 type-body-medium text-error">{error}</p> : null}
          </div>
        </div>
      </Card>

      <div className="flex items-center justify-between">
        <Button variant="text" icon="arrow_back" onClick={onBack}>
          Back
        </Button>
        <div className="flex gap-2">
          {streaming ? (
            <Button variant="outlined" onClick={() => abort.current?.abort()}>
              Stop
            </Button>
          ) : (
            <Button onClick={() => void send()} icon="send" loading={streaming}>
              Send test message
            </Button>
          )}
          <Button variant={text ? "filled" : "tonal"} onClick={onDone} disabled={!text || streaming}>
            Go to Home
          </Button>
        </div>
      </div>
      <p className="type-label-medium text-on-surface-variant">
        Gateway: {status.data ? `${status.data.runtime === "local" ? "Local" : "Worker"} · v${status.data.version}` : "checking…"}
      </p>
    </div>
  );
}
