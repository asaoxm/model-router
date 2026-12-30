"use client";

import Link from "next/link";
import { useState } from "react";
import { Badge, Button, Card, Switch, useSnackbar } from "@/components/ui";
import { useAnswerCatalogChange, useCatalogWatch, useCatalogWatchBack, useRefreshCatalog, useSetCatalogWatchAuto } from "@/lib/api/queries";
import type { CatalogWatchStatus } from "@/lib/api/schemas";
import { formatDate, formatPrice, formatRelativeTime } from "@/lib/utils/format";

const SHOWN = 3;
type Held = CatalogWatchStatus["held"][number];

const QUESTION: Record<Held["kind"], (subject: string) => { title: string; advice: string }> = {
  address: (subject) => ({ title: `${subject} has a new address`, advice: "Your key would be sent there. Say yes only if the provider has announced it." }),
  key: (subject) => ({ title: `${subject} is new and asks for a key that is already in use here`, advice: "Say yes only if you trust this provider with that key." }),
  price: (subject) => ({ title: `${subject} has a very different price`, advice: "Until you answer, the old price is used in estimates." }),
  everything: () => ({ title: "The model list changed much more than usual", advice: "This can happen after a long break. It can also mean that the source is broken." }),
};

function NewModelRow({ model }: { model: CatalogWatchStatus["news"][number] }) {
  return (
    <li className="space-y-1 py-2.5">
      <div className="flex flex-wrap items-center gap-2">
        <Link href={"/dashboard/models?model=" + encodeURIComponent(model.modelId)} className="type-title-medium text-primary hover:underline">{model.name}</Link>
        {model.evidence ? <Badge tone={model.evidence === "published" ? "success" : "neutral"}>{model.evidence === "published" ? "Published score" : "Estimated score"}</Badge> : null}
      </div>
      <p className="type-body-medium text-on-surface-variant">
        {[
          `By ${model.maker}`,
          model.released && /^\d{4}-\d{2}-\d{2}$/.test(model.released) ? `released ${formatDate(Date.parse(model.released))}` : null,
          model.pricePerMTok ? `${formatPrice(model.pricePerMTok.input)} in, ${formatPrice(model.pricePerMTok.output)} out per million tokens` : "no price listed",
        ].filter(Boolean).join(" · ")}
      </p>
      {model.suggestedFor.length ? <p className="type-body-medium text-on-surface">Now suggested for {model.suggestedFor.join(", ")}.</p> : null}
    </li>
  );
}

/** What the daily check found, and the few changes that need an answer. */
export function NewModels() {
  const watch = useCatalogWatch();
  const check = useRefreshCatalog();
  const answer = useAnswerCatalogChange();
  const back = useCatalogWatchBack();
  const setAuto = useSetCatalogWatchAuto();
  const [all, setAll] = useState(false);
  const { show } = useSnackbar();
  if (!watch.data?.available) return null;
  const { auto, checking, checkedAt, canGoBack, sources, held, news, unlisted } = watch.data;
  const failed = (error: Error) => show({ message: error.message });
  const questions = held.filter(({ usedFrom }) => usedFrom === null);
  const waiting = held.length - questions.length;
  const down = sources.filter(({ ok }) => !ok);

  return (
    <Card className="mb-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="mr-auto">
          <h2 className="type-title-medium text-on-surface">New models</h2>
          <p className="type-body-medium text-on-surface-variant">
            {checkedAt === null ? "Not checked yet." : `Checked ${formatRelativeTime(checkedAt)}.`} {auto ? "" : "The daily check is off."}
          </p>
        </div>
        <Button
          variant="outlined" icon="refresh" loading={check.isPending || checking}
          onClick={() => check.mutate(undefined, { onSuccess: () => show({ message: "The model list is up to date." }), onError: failed })}
        >
          Check now
        </Button>
      </div>

      {questions.length ? (
        <section aria-label="Waiting for your answer" className="mt-3 space-y-2">
          {questions.map((change) => {
            const { title, advice } = QUESTION[change.kind](change.subject);
            return (
              <div key={change.id} className="space-y-2 rounded-xl border border-outline-variant p-3">
                <h3 className="type-title-medium text-on-surface">{title}</h3>
                <p className="type-body-medium break-words text-on-surface-variant">Now: {change.before}<br />New: {change.after}</p>
                <p className="type-body-medium text-on-surface">{advice}</p>
                <div className="flex flex-wrap gap-2">
                  <Button variant="outlined" disabled={answer.isPending} onClick={() => answer.mutate({ id: change.id, use: false }, { onError: failed })}>Keep the old one</Button>
                  <Button variant="outlined" disabled={answer.isPending} onClick={() => answer.mutate({ id: change.id, use: true }, { onError: failed })}>Use the new one</Button>
                </div>
              </div>
            );
          })}
        </section>
      ) : null}

      {news.length ? (
        <>
          <ul className="mt-2 divide-y divide-outline-variant">
            {(all ? news : news.slice(0, SHOWN)).map((model) => <NewModelRow key={model.modelId} model={model} />)}
          </ul>
          {news.length > SHOWN ? <Button variant="text" aria-expanded={all} onClick={() => setAll(!all)}>{all ? "Show fewer" : `Show all ${news.length}`}</Button> : null}
        </>
      ) : checkedAt !== null ? <p className="mt-2 type-body-medium text-on-surface-variant">Nothing new in the last 60 days of checks.</p> : null}

      <details className="mt-1">
        <summary className="state-layer min-h-12 cursor-pointer rounded-lg py-3 type-label-large text-primary">About these checks</summary>
        <div className="space-y-3 type-body-medium text-on-surface-variant">
          <p>
            Once a day this computer reads the public lists of models.dev, OpenRouter and Epoch AI. Your prompts and keys are not sent to them.
            An estimated score comes from price, size and release date, so treat it as a first guess.
          </p>
          {waiting ? <p>{waiting === 1 ? "1 large price change is" : `${waiting} large price changes are`} used after two days, if the price stays.</p> : null}
          {down.map(({ name, message }) => <p key={name} className="text-error">{name} could not be read. {message} The last good list is used.</p>)}
          {unlisted.length ? <p>Listed by your providers, but without a known price yet: {unlisted.map(({ providerId, id }) => `${id} (${providerId})`).join(", ")}.</p> : null}
          <Switch
            checked={auto} disabled={setAuto.isPending} label="Check every day" description="Runs while the gateway is on."
            onCheckedChange={(on) => setAuto.mutate(on, { onError: failed })}
          />
          {canGoBack ? (
            <Button
              variant="outlined" loading={back.isPending}
              onClick={() => back.mutate(undefined, { onSuccess: () => show({ message: "The previous list is back. The daily check is off." }), onError: failed })}
            >
              Go back to the previous list
            </Button>
          ) : null}
        </div>
      </details>
    </Card>
  );
}
