"use client";

import { useState } from "react";
import Link from "next/link";
import { Button, buttonVariants } from "@/components/ui";
import { EMPTY_REQUEST_FILTERS, useRequests } from "@/lib/api/queries";
import type { RequestLog } from "@/lib/api/schemas";
import { exampleLine } from "./example-import";

const MAX_LISTED = 20;

/** Requests the log kept the content of: the prompt, and a reply to start the expected answer from. */
export function reusableRequests(rows: readonly RequestLog[]): Array<RequestLog & { prompt: string; response: string }> {
  return rows
    .filter((row): row is RequestLog & { prompt: string; response: string } => row.status === "ok" && Boolean(row.prompt?.trim()) && Boolean(row.response?.trim()))
    .slice(0, MAX_LISTED);
}

/**
 * Turns logged requests into examples. Shown only with what the log kept:
 * content is stored only when prompt logging is on.
 */
export function ActivityExamples({ onAdd }: { onAdd: (lines: string[], note: string) => void }) {
  const [open, setOpen] = useState(false);
  if (!open) {
    return (
      <Button variant="text" icon="history" onClick={() => setOpen(true)} aria-expanded={false}>
        Add from Activity
      </Button>
    );
  }
  // Mounted only when open, so the sheet does not read the request log until asked.
  return <ActivityList onAdd={onAdd} onClose={() => setOpen(false)} />;
}

function ActivityList({ onAdd, onClose }: { onAdd: (lines: string[], note: string) => void; onClose: () => void }) {
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const requests = useRequests({ ...EMPTY_REQUEST_FILTERS, range: "7d" }, false);
  const rows = reusableRequests(requests.data?.pages.flatMap((page) => page.items) ?? []);

  return (
    <div className="mt-2 rounded-card border border-outline-variant p-3" role="group" aria-label="Requests from Activity">
      {requests.isPending ? (
        <p className="type-body-medium text-on-surface-variant">Loading requests…</p>
      ) : rows.length === 0 ? (
        <div className="space-y-2">
          <p className="type-body-medium text-on-surface-variant">
            No request from the last 7 days has its prompt and reply stored; turn on prompt logging to reuse them here.
          </p>
          <Link href="/dashboard/settings/data-and-privacy" className={buttonVariants({ variant: "text" })}>
            Open Data &amp; privacy
          </Link>
        </div>
      ) : (
        <>
          <p className="type-label-medium text-on-surface-variant">
            The reply becomes the expected answer: check each one before you test. Streamed replies are not stored.
          </p>
          <ul className="mt-2 max-h-64 space-y-1 overflow-y-auto">
            {rows.map((row) => (
              <li key={row.id}>
                <label className="flex min-h-12 cursor-pointer items-start gap-3 py-1">
                  <input
                    type="checkbox"
                    className="mt-1 size-5 accent-primary"
                    checked={chosen.has(row.id)}
                    onChange={(event) => {
                      const next = new Set(chosen);
                      if (event.target.checked) next.add(row.id);
                      else next.delete(row.id);
                      setChosen(next);
                    }}
                  />
                  <span className="min-w-0">
                    <span className="block truncate type-body-medium text-on-surface">{row.prompt}</span>
                    <span className="block truncate type-label-medium text-on-surface-variant">
                      {row.servedModel}: {row.response}
                    </span>
                  </span>
                </label>
              </li>
            ))}
          </ul>
          <div className="mt-2 flex flex-wrap gap-2">
            <Button
              variant="text"
              disabled={chosen.size === 0}
              onClick={() => {
                const picked = rows.filter((row) => chosen.has(row.id));
                onAdd(
                  picked.map((row) => exampleLine({ input: row.prompt, expected: row.response })),
                  `Added ${picked.length} example${picked.length === 1 ? "" : "s"} from Activity. Check the expected answers.`,
                );
                onClose();
              }}
            >
              Add {chosen.size || ""} example{chosen.size === 1 ? "" : "s"}
            </Button>
            <Button variant="text" onClick={onClose}>
              Close
            </Button>
          </div>
        </>
      )}
    </div>
  );
}
