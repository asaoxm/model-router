"use client";

import Link from "next/link";
import { useSyncExternalStore } from "react";
import { Chip, SegmentedButton } from "@/components/ui";
import { EvidenceBadge } from "@/components/evidence-badge";
import { useIsMember } from "@/lib/auth/role";
import { accessSchema, type Access, type Recommendation, type SmartRoutingResult, type WorkKind } from "@/lib/api/schemas";

const ACCESS_LABELS: Record<Access, string> = {
  claude: "Claude", chatgpt: "ChatGPT", gemini: "Gemini", cursor: "Cursor", keys: "My API keys", local: "Models on this computer",
};
const PICK_LABELS = { best: "Best result", value: "Best value", free: "Free on this computer" } as const;

const ACCESS_KEY = "mr.guide.access.v1";
const listeners = new Set<() => void>();
/** Used when the browser blocks storage, so the choice still holds until the page closes. */
let remembered = "[]";

function readAccess(): string {
  try { return window.localStorage.getItem(ACCESS_KEY) ?? remembered; } catch { return remembered; }
}

function parseAccess(raw: string): Access[] {
  try { return accessSchema.array().parse(JSON.parse(raw)); } catch { return []; }
}

/** What the user can use. Kept in this browser only. */
export function useAccess(): [Access[], (next: Access[]) => void] {
  const raw = useSyncExternalStore((notify) => { listeners.add(notify); return () => listeners.delete(notify); }, readAccess, () => "[]");
  return [parseAccess(raw), (next) => {
    remembered = JSON.stringify(next);
    try { window.localStorage.setItem(ACCESS_KEY, remembered); } catch { /* Kept in memory. */ }
    for (const notify of listeners) notify();
  }];
}

export function AccessPicker({ value, onChange }: { value: Access[]; onChange: (next: Access[]) => void }) {
  const member = useIsMember();
  return (
    <fieldset className="space-y-2">
      <legend className="type-label-large text-on-surface-variant">What can you use?</legend>
      <div className="flex flex-wrap gap-2">
        {accessSchema.options.filter((entry) => !member || (entry !== "keys" && entry !== "local")).map((entry) => (
          <Chip
            key={entry}
            selected={value.includes(entry)}
            aria-pressed={value.includes(entry)}
            onClick={() => onChange(value.includes(entry) ? value.filter((other) => other !== entry) : [...value, entry])}
          >
            {ACCESS_LABELS[entry]}
          </Chip>
        ))}
      </div>
      <p className="type-label-medium text-on-surface-variant">Choose none to see every model.</p>
    </fieldset>
  );
}

export function WorkPicker({ work, onChange }: { work: SmartRoutingResult["work"]; onChange: (kind: WorkKind) => void }) {
  return (
    <div className="space-y-1">
      <SegmentedButton
        label="Kind of work"
        value={work.kind}
        onChange={(kind) => onChange(kind === "agent" ? "agent" : "chat")}
        options={[{ value: "chat", label: "Chat answer" }, { value: "agent", label: "Coding agent" }]}
      />
      <p className="type-label-medium text-on-surface-variant">
        {work.guessed ? "Guessed from your text. " : ""}
        {work.kind === "agent" ? "Prices are for the whole task." : "Prices are for one answer."}
      </p>
    </div>
  );
}

function price(option: Recommendation, whole: boolean): string {
  const usd = option.estimatedCostUsd;
  if (usd === null) return "Price unknown";
  if (usd === 0) return "No token cost";
  const amount = usd < 0.001 ? "Less than $0.001" : `About $${usd.toLocaleString("en", { maximumSignificantDigits: 2 })}`;
  return `${amount} ${whole ? "for the task" : "per answer"} at API prices`;
}

function PickCard({ title, option, note, whole, member }: { title: string; option: Recommendation | null; note: string | null; whole: boolean; member: boolean }) {
  return (
    <li className="space-y-1.5 rounded-xl border border-outline-variant p-3">
      <h4 className="type-label-large text-on-surface-variant">{title}</h4>
      {option ? (
        <>
          <div className="flex flex-wrap items-center gap-2">
            {member ? <span className="type-title-medium text-on-surface">{option.modelName}</span> : (
              <Link href={"/dashboard/models?model=" + encodeURIComponent(option.modelId)} className="type-title-medium text-primary hover:underline">
                {option.modelName}
              </Link>
            )}
            <EvidenceBadge evidence={option.evidence} />
          </div>
          <p className="type-body-medium text-on-surface-variant">
            {price(option, whole)}
            {option.chance === null ? "" : ` · ${Math.round(100 * option.chance)}% predicted chance of ${whole ? "finishing" : "a right answer"}`}
          </p>
        </>
      ) : <p className="type-body-medium text-on-surface-variant">{note}</p>}
    </li>
  );
}

export function Picks({ result }: { result: SmartRoutingResult }) {
  const whole = result.work.kind === "agent";
  // The free models run on the owner's computer, so a member cannot use them.
  const member = useIsMember();
  const best = result.picks.find((pick) => pick.kind === "best")?.option;
  const value = result.picks.find((pick) => pick.kind === "value")?.option;
  const same = Boolean(best && value && best.modelId === value.modelId);
  return (
    <section className="@container space-y-2">
      <h3 className="type-title-medium text-on-surface">Suggested models</h3>
      <ul className="grid gap-2 @2xl:auto-cols-fr @2xl:grid-flow-col">
        {result.picks.filter((pick) => !(same && pick.kind === "value") && !(member && pick.kind === "free")).map((pick) => (
          <PickCard key={pick.kind} title={same && pick.kind === "best" ? "Best result and best value" : PICK_LABELS[pick.kind]} option={pick.option} note={pick.note} whole={whole} member={member} />
        ))}
      </ul>
      {result.outside ? (
        <p className="type-body-medium text-on-surface-variant">
          {result.outside.modelName} is not on your list, but it has a clearly better chance
          {result.outside.chance === null ? "" : ` (${Math.round(100 * result.outside.chance)}%)`}.
        </p>
      ) : null}
    </section>
  );
}
