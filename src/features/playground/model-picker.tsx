"use client";

import * as Popover from "@radix-ui/react-popover";
import { useState } from "react";
import { Badge, Button, Icon, SearchBar, Skeleton } from "@/components/ui";
import { EMPTY_MODEL_FILTERS, useModels } from "@/lib/api/queries";
import type { Capability } from "@/lib/api/schemas";
import { cn } from "@/lib/utils/cn";
import { formatContext, formatPrice } from "@/lib/utils/format";

/** Provider id the server uses for models discovered from the loopback Ollama daemon. */
const LOCAL_PROVIDER_ID = "ollama";

const CAPABILITY_ICON: Record<Capability, { icon: string; label: string }> = {
  tools: { icon: "build", label: "Tools" },
  vision: { icon: "visibility", label: "Vision" },
  reasoning: { icon: "psychology", label: "Reasoning" },
  json: { icon: "data_object", label: "JSON" },
  embedding: { icon: "hub", label: "Embedding" },
};

const TIER_LABEL = { small: "Small", medium: "Medium", large: "Large" } as const;

const SMART_ROUTES = [
  { value: "auto", label: "Auto (rules)", hint: "Your routing policy" },
  { value: "router/smart", label: "Smart static", hint: "Task and evidence fit" },
  { value: "router/cascade", label: "Cheap, then checked", hint: "Small model; a large one if the answer fails a check" },
  { value: "cheapest", label: "Cheapest", hint: "Lowest price" },
  { value: "fastest", label: "Fastest", hint: "Lowest latency" },
  { value: "router/small", label: "Tiny", hint: "Small models" },
  { value: "router/large", label: "Large", hint: "Largest models" },
];

export function modelLabel(value: string): string {
  return SMART_ROUTES.find((route) => route.value === value)?.label ?? value.split("/").at(-1) ?? value;
}

export function ModelPicker({
  value,
  onChange,
  compact,
}: {
  value: string;
  onChange: (value: string) => void;
  compact?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const models = useModels({ ...EMPTY_MODEL_FILTERS, q: query }, 30, open);
  const browsing = query.trim() === "";
  const local = useModels({ ...EMPTY_MODEL_FILTERS, provider: LOCAL_PROVIDER_ID }, 20, open && browsing);
  const localRows = browsing ? (local.data?.pages.flatMap((page) => page.items) ?? []) : [];
  const localIds = new Set(localRows.map((model) => model.id));
  const rows = (models.data?.pages.flatMap((page) => page.items) ?? [])
    .filter((model) => !localIds.has(model.id))
    .slice(0, 20);

  const choose = (next: string) => {
    onChange(next);
    setOpen(false);
    setQuery("");
  };

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <Button
          variant="outlined"
          size={compact ? "sm" : "md"}
          trailingIcon="arrow_drop_down"
          aria-label={`Model: ${modelLabel(value)}`}
          className="max-w-[240px]"
        >
          <span className="truncate">{modelLabel(value)}</span>
        </Button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="end"
          sideOffset={6}
          className="anim-menu z-[70] w-[min(92vw,380px)] rounded-xl border border-outline-variant bg-surface-container-high p-2 shadow-menu"
        >
          <SearchBar
            autoFocus
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onClear={() => setQuery("")}
            placeholder="Search models"
            aria-label="Search models"
            className="h-10 bg-surface"
          />
          <div className="m3-scroll mt-2 max-h-80 overflow-y-auto" role="listbox" aria-label="Model options">
            {browsing ? (
              <>
                <p className="px-2 pb-1 pt-2 type-label-medium uppercase tracking-wide text-on-surface-variant">
                  Smart routing
                </p>
                {SMART_ROUTES.map((route) => (
                  <button
                    key={route.value}
                    type="button"
                    role="option"
                    aria-selected={route.value === value}
                    onClick={() => choose(route.value)}
                    className={cn(
                      "flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left",
                      route.value === value ? "bg-secondary-container" : "hover:bg-on-surface/8",
                    )}
                  >
                    <Icon name="auto_awesome" size={18} className="text-primary" />
                    <span className="type-body-medium text-on-surface">{route.label}</span>
                    <span className="ml-auto type-label-medium text-on-surface-variant">{route.hint}</span>
                  </button>
                ))}
                {localRows.length > 0 ? (
                  <>
                    <p className="px-2 pb-1 pt-3 type-label-medium uppercase tracking-wide text-on-surface-variant">
                      Local
                    </p>
                    {localRows.map((model) => (
                      <button
                        key={model.id}
                        type="button"
                        role="option"
                        aria-selected={model.id === value}
                        onClick={() => choose(model.id)}
                        className={cn(
                          "flex min-h-12 w-full items-center gap-2 rounded-lg px-2 py-2 text-left",
                          model.id === value ? "bg-secondary-container" : "hover:bg-on-surface/8",
                        )}
                      >
                        <Icon name="computer" size={18} className="text-primary" />
                        <span className="min-w-0 flex-1 truncate type-body-medium text-on-surface">{model.name}</span>
                        <Badge tone="primary">Local</Badge>
                      </button>
                    ))}
                  </>
                ) : null}
                <p className="px-2 pb-1 pt-3 type-label-medium uppercase tracking-wide text-on-surface-variant">
                  Models
                </p>
              </>
            ) : null}

            {models.isLoading ? (
              <div className="space-y-1 p-2">
                <Skeleton className="h-8" />
                <Skeleton className="h-8" />
              </div>
            ) : rows.length === 0 ? (
              <p className="px-2 py-3 type-body-medium text-on-surface-variant">No models match.</p>
            ) : (
              rows.map((model) => (
                <button
                  key={model.id}
                  type="button"
                  role="option"
                  aria-selected={model.id === value}
                  onClick={() => choose(model.id)}
                  className={cn(
                    "flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left",
                    model.id === value ? "bg-secondary-container" : "hover:bg-on-surface/8",
                  )}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <p className="truncate type-body-medium text-on-surface">{model.slug}</p>
                      {model.ready ? <Badge tone="success">Ready</Badge> : <Badge tone="neutral">No key</Badge>}
                    </div>
                    <p className="truncate type-label-medium text-on-surface-variant">
                      {model.author} · {TIER_LABEL[model.tier]} · {formatContext(model.contextWindow)} ctx ·{" "}
                      {formatPrice(model.inputPricePerMTok)} / {formatPrice(model.outputPricePerMTok)} per 1M
                    </p>
                    <div className="mt-0.5 flex items-center gap-2 type-label-medium text-on-surface-variant">
                      <span>
                        {model.providerCount} provider{model.providerCount === 1 ? "" : "s"}
                      </span>
                      {model.capabilities.slice(0, 3).map((capability) => (
                        <span key={capability} title={CAPABILITY_ICON[capability].label}>
                          <Icon
                            name={CAPABILITY_ICON[capability].icon}
                            size={14}
                            label={CAPABILITY_ICON[capability].label}
                          />
                        </span>
                      ))}
                    </div>
                  </div>
                </button>
              ))
            )}
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
