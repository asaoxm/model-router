"use client";

import { useId, useState } from "react";
import { Badge, Button, IconButton, SideSheet } from "@/components/ui";
import { useDeletePromptVersion, usePromptHistory } from "@/lib/api/queries";
import type { PromptVersion } from "@/lib/api/schemas";
import { diffWords } from "./word-diff";

const VERDICT = {
  "clearly-better": { label: "Clearly better", tone: "success" },
  "clearly-worse": { label: "Clearly worse", tone: "error" },
  "no-clear-difference": { label: "No clear difference", tone: "neutral" },
} as const;

/** Versions grouped by prompt name, newest group first; each group newest first. */
export function groupVersions(versions: readonly PromptVersion[]): Array<{ family: string; versions: PromptVersion[] }> {
  const groups = new Map<string, PromptVersion[]>();
  for (const version of [...versions].sort((a, b) => b.createdAt - a.createdAt)) {
    groups.set(version.family, [...(groups.get(version.family) ?? []), version]);
  }
  return [...groups.entries()].map(([family, entries]) => ({ family, versions: entries }));
}

export function PromptHistorySheet({ open, onOpenChange, onApply, onImprove }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onApply: (prompt: string) => void;
  /** Opens Improve prompt, from the empty state. */
  onImprove: () => void;
}) {
  return (
    <SideSheet
      open={open}
      onOpenChange={onOpenChange}
      width="wide"
      title="Prompt history"
      description="Versions you saved from Improve prompt, with their scores. Each shows what changed from the version saved before it."
    >
      {open ? <HistoryList onApply={onApply} onImprove={onImprove} /> : null}
    </SideSheet>
  );
}

function HistoryList({ onApply, onImprove }: { onApply: (prompt: string) => void; onImprove: () => void }) {
  const history = usePromptHistory();
  const remove = useDeletePromptVersion();
  const groups = groupVersions(history.data?.versions ?? []);
  if (history.isLoading) return <p className="type-body-medium text-on-surface-variant">Loading saved versions…</p>;
  if (history.error) return <p role="alert" className="type-body-medium text-error">{history.error.message}</p>;
  if (!groups.length) {
    return (
      <div className="space-y-3">
        <p className="type-body-large text-on-surface">No saved versions yet. Run a test in Improve prompt, then choose Save to history.</p>
        <Button variant="tonal" icon="fact_check" onClick={onImprove}>Open Improve prompt</Button>
      </div>
    );
  }
  return (
    <div className="space-y-6">
      {remove.error ? <p role="alert" className="type-body-medium text-error">{remove.error.message}</p> : null}
      {groups.map((group) => (
        <section key={group.family} aria-label={group.family} className="space-y-3">
          <h3 className="type-title-medium text-on-surface">{group.family}</h3>
          <ol className="space-y-3">
            {group.versions.map((version, index) => (
              <VersionCard
                key={version.id}
                version={version}
                previous={group.versions[index + 1]}
                onApply={() => onApply(version.prompt)}
                onDelete={() => remove.mutate(version.id)}
              />
            ))}
          </ol>
        </section>
      ))}
    </div>
  );
}

function VersionCard({ version, previous, onApply, onDelete }: {
  version: PromptVersion;
  previous: PromptVersion | undefined;
  onApply: () => void;
  onDelete: () => void;
}) {
  const headingId = useId();
  const [showDiff, setShowDiff] = useState(false);
  const changed = previous && previous.prompt !== version.prompt;
  return (
    <li aria-labelledby={headingId} className="rounded-lg border border-outline-variant p-3">
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <p id={headingId} className="type-title-small text-on-surface">{version.label}</p>
          <p className="type-label-medium text-on-surface-variant">
            {new Date(version.createdAt).toLocaleString()}
            {version.modelId ? ` · ${version.modelId}` : ""}
            {version.passes !== null && version.completed !== null ? ` · passed ${version.passes}/${version.completed}` : ""}
            {version.check ? ` · ${version.check} check` : ""}
          </p>
        </div>
        {version.recommended ? <Badge tone="success">Recommended</Badge>
          : version.verdict ? <Badge tone={VERDICT[version.verdict].tone}>{VERDICT[version.verdict].label}</Badge> : null}
        <IconButton icon="delete" size="sm" label={`Delete ${version.label}`} onClick={onDelete} />
      </div>
      <p className="mt-2 whitespace-pre-wrap break-words type-body-medium text-on-surface">
        {showDiff && previous
          ? diffWords(previous.prompt, version.prompt).map((part, at) => part.kind === "same" ? <span key={at}>{part.text}</span>
            : part.kind === "added"
              ? <ins key={at} className="rounded-sm bg-primary-container text-on-primary-container no-underline">{part.text}</ins>
              : <del key={at} className="text-error line-through">{part.text}</del>)
          : version.prompt}
      </p>
      <div className="mt-2 flex flex-wrap gap-2">
        <Button variant="tonal" size="sm" icon="edit_note" onClick={onApply}>Use this version</Button>
        {changed ? (
          <Button variant="text" size="sm" icon="difference" aria-pressed={showDiff} onClick={() => setShowDiff((value) => !value)}>
            {showDiff ? "Hide changes" : `Changes from ${previous.label}`}
          </Button>
        ) : null}
      </div>
    </li>
  );
}
