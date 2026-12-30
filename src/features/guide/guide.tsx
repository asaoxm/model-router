"use client";

import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";
import { Button, Card, Switch, TextField, useSnackbar } from "@/components/ui";
import { ErrorState } from "@/components/error-state";
import { AccessPicker, Picks, useAccess, WorkPicker } from "@/features/routing/picks";
import { useOptimizePrompt, useRecommendRouting } from "@/lib/api/queries";
import { MAX_PROMPT_OPTIMIZATION_CHARS, type SmartRoutingResult, type WorkKind } from "@/lib/api/schemas";
import { agentPrompt, withAnswer } from "../../../server/prompts/agent-prompt";
import { saveHandoff } from "./handoff";
import { RecentTasks } from "./recent-tasks";
import { titleOf, useGuideTasks, type GuideTask } from "./tasks";

interface Run {
  id: string;
  draft: string;
  asked: GuideTask["asked"];
}

const FIELD = "m3-scroll w-full resize-y rounded-field border border-outline bg-surface px-3 py-2 type-body-large text-on-surface focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary";

export function Guide() {
  const [draft, setDraft] = useState("");
  const [image, setImage] = useState(false);
  const [run, setRun] = useState<Run | null>(null);
  const [answer, setAnswer] = useState("");
  const [access, setAccess] = useAccess();
  const recommend = useRecommendRouting();
  const optimize = useOptimizePrompt();
  const history = useGuideTasks();
  const questionRef = useRef<HTMLInputElement>(null);
  const draftId = useId();

  const question = optimize.data?.clarifyingQuestion ?? null;
  // Kept while new picks load, so a changed kind of work does not wipe what the user typed below.
  const [routing, setRouting] = useState<SmartRoutingResult | null>(null);
  const draftRef = useRef<HTMLTextAreaElement>(null);
  const tooLong = draft.length > MAX_PROMPT_OPTIMIZATION_CHARS;
  const changed = run !== null && run.draft !== draft;

  useEffect(() => { if (question) questionRef.current?.focus(); }, [question]);

  /** The picks come first; the improved prompt follows when the local model has written it. */
  function suggest(prompt: string, work?: WorkKind, nextAccess = access) {
    recommend.mutate({
      prompt, inputModalities: image ? ["text", "image"] : ["text"], usesTools: false, structuredOutput: false,
      access: nextAccess, ...(work ? { work } : {}),
    }, { onSuccess: setRouting });
  }

  function start() {
    if (!draft.trim() || tooLong) return;
    setRun({ id: crypto.randomUUID(), draft, asked: "no" });
    setAnswer("");
    setRouting(null);
    suggest(draft);
    optimize.mutate({ prompt: draft });
  }

  function reset() {
    setRun(null);
    setRouting(null);
    setDraft("");
    setImage(false);
    recommend.reset();
    optimize.reset();
    draftRef.current?.focus();
  }

  function reply(asked: "answered" | "skipped") {
    if (!run || !question) return;
    const prompt = asked === "answered" ? withAnswer(run.draft, question, answer) : run.draft;
    setRun({ ...run, asked });
    optimize.mutate({ prompt: prompt.slice(0, MAX_PROMPT_OPTIMIZATION_CHARS), asked: true });
  }

  return (
    <div className="space-y-4">
      <Card>
        <form className="space-y-3" onSubmit={(event) => { event.preventDefault(); start(); }}>
          <label htmlFor={draftId} className="block type-title-large text-on-surface">What do you want to get done?</label>
          <textarea
            id={draftId}
            ref={draftRef}
            rows={3}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            placeholder="A rough idea is enough. For example: fix the login bug in our app."
            aria-describedby={`${draftId}-note`}
            className={FIELD}
          />
          <p id={`${draftId}-note`} className={tooLong ? "type-body-medium text-error" : "type-body-medium text-on-surface-variant"}>
            {tooLong ? `Use up to ${MAX_PROMPT_OPTIMIZATION_CHARS.toLocaleString("en-US")} characters.` : "Leave out passwords and keys."}
          </p>
          <details>
            <summary className="state-layer min-h-12 cursor-pointer rounded-lg py-3 type-label-large text-primary">
              {access.length ? `What you can use (${access.length} chosen)` : "What can you use?"}
            </summary>
            <div className="space-y-2 pt-1">
              <AccessPicker value={access} onChange={(next) => { setAccess(next); if (run && routing) suggest(run.draft, routing.work.kind, next); }} />
              <Switch checked={image} onCheckedChange={setImage} label="My task has an image" />
            </div>
          </details>
          <div className="flex justify-end">
            {run && !changed ? (
              <Button key="new" type="button" variant="tonal" size="lg" onClick={reset}>New task</Button>
            ) : (
              <Button key="get" type="submit" size="lg" disabled={!draft.trim() || tooLong || optimize.isPending}>Get my prompt</Button>
            )}
          </div>
        </form>

        {run ? (
          <div className="mt-4 space-y-6 border-t border-outline-variant pt-4">
            {optimize.isPending ? (
              <p role="status" className="type-body-medium text-on-surface-variant">Checking your prompt. The first time can take a minute…</p>
            ) : optimize.isError ? (
              <ErrorState error={optimize.error} onRetry={() => { if (optimize.variables) optimize.mutate(optimize.variables); }} />
            ) : question ? (
              <form className="space-y-3" onSubmit={(event) => { event.preventDefault(); if (answer.trim()) reply("answered"); }}>
                <TextField ref={questionRef} label={question} helper="Only you know this. A guess could make the answer wrong." value={answer} onChange={(event) => setAnswer(event.target.value)} maxLength={4_000} />
                <div className="flex flex-wrap justify-end gap-2">
                  <Button variant="text" size="lg" type="button" onClick={() => reply("skipped")}>Skip</Button>
                  <Button size="lg" type="submit" disabled={!answer.trim()}>Add answer</Button>
                </div>
              </form>
            ) : optimize.data && routing ? (
              <ReadyPrompt
                key={run.id}
                original={run.draft}
                prompt={optimize.data.optimizedPrompt}
                notes={optimize.data.notes}
                agent={routing.work.kind === "agent"}
                large={routing.assessment.complexity === "complex"}
                onUsed={() => {
                  const known = history.tasks.find(({ id }) => id === run.id);
                  history.save({
                    id: run.id, at: known?.at ?? Date.now(), title: titleOf(run.draft), work: routing.work.kind, asked: run.asked,
                    picks: routing.picks.flatMap(({ option }) => option ? [{ id: option.modelId, name: option.modelName }] : [])
                      .filter((pick, index, all) => all.findIndex(({ id }) => id === pick.id) === index),
                    outcome: known?.outcome ?? null, used: known?.used ?? null,
                  });
                }}
              />
            ) : null}

            {recommend.isError ? (
              <ErrorState error={recommend.error} onRetry={() => { if (recommend.variables) recommend.mutate(recommend.variables); }} />
            ) : routing ? (
              <div className="space-y-4">
                <WorkPicker work={routing.work} onChange={(kind) => suggest(run.draft, kind)} />
                <Picks result={routing} />
              </div>
            ) : (
              <p role="status" className="type-body-medium text-on-surface-variant">Choosing models…</p>
            )}
          </div>
        ) : null}
      </Card>
      <RecentTasks history={history} />
    </div>
  );
}

function ReadyPrompt({ original, prompt, notes, agent, large, onUsed }: {
  original: string; prompt: string; notes: readonly string[]; agent: boolean; large: boolean; onUsed: () => void;
}) {
  const router = useRouter();
  const { show } = useSnackbar();
  const [text, setText] = useState(prompt);
  const [place, setPlace] = useState("");
  const [check, setCheck] = useState("");
  const [planFirst, setPlanFirst] = useState(large);
  const id = useId();
  const messages = agent ? agentPrompt({ prompt: text, place, check, planFirst }) : [text.trim()];

  const copy = async (value: string, message: string) => {
    try {
      await navigator.clipboard.writeText(value);
      show({ message });
      onUsed();
    } catch {
      show({ message: "Copy failed. Select the text instead." });
    }
  };

  return (
    <section className="space-y-3" aria-labelledby={`${id}-title`}>
      <h3 id={`${id}-title`} className="type-title-medium text-on-surface">Your prompt</h3>
      <textarea id={`${id}-text`} aria-labelledby={`${id}-title`} rows={Math.min(10, Math.max(3, Math.ceil(text.length / 80) + text.split("\n").length - 1))} value={text} onChange={(event) => setText(event.target.value)} className={FIELD} />
      {notes.map((note) => <p key={note} className="type-body-medium text-on-surface-variant">{note}</p>)}
      {text.trim() !== original.trim() ? (
        <Button variant="text" size="lg" type="button" onClick={() => setText(original)}>Use my own words</Button>
      ) : null}
      {agent ? (
        <>
          <TextField label="Where is the work? (optional)" placeholder="For example: src/auth" value={place} onChange={(event) => setPlace(event.target.value)} />
          <TextField label="How will you know it works? (optional)" placeholder="For example: refreshing keeps me signed in" value={check} onChange={(event) => setCheck(event.target.value)} />
          <Switch checked={planFirst} onCheckedChange={setPlanFirst} label="Ask for a plan first" description="Better for large jobs. You get the follow-up messages too." />
          <details>
            <summary className="state-layer min-h-12 cursor-pointer rounded-lg py-3 type-label-large text-primary">See what you will paste</summary>
            <pre className="m3-scroll max-h-80 overflow-auto whitespace-pre-wrap break-words rounded-xl bg-surface-container-high p-3 type-body-medium text-on-surface" tabIndex={0} aria-label="Prompt to paste">{messages[0]}</pre>
          </details>
        </>
      ) : null}
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="text" size="lg" type="button" disabled={!text.trim()} onClick={() => { saveHandoff(text); onUsed(); router.push("/dashboard/playground"); }}>
          Open in Playground
        </Button>
        <Button size="lg" type="button" icon="content_copy" disabled={!text.trim()} onClick={() => void copy(messages[0], agent ? "Copied. Paste it into your agent." : "Prompt copied")}>
          {agent ? "Copy for my agent" : "Copy prompt"}
        </Button>
      </div>
      {agent ? <p className="type-body-medium text-on-surface-variant">Works in Claude Code, Codex, Cursor and similar agents.</p> : null}
      {messages.length > 1 ? (
        <ol className="space-y-2" aria-label="Follow-up messages">
          {messages.slice(1).map((message, index) => (
            <li key={message} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-outline-variant p-3">
              <p className="min-w-0 flex-1 type-body-medium text-on-surface">{message}</p>
              <Button variant="text" size="lg" type="button" onClick={() => void copy(message, "Message copied")} aria-label={`Copy message ${index + 2}`}>Copy</Button>
            </li>
          ))}
        </ol>
      ) : null}
    </section>
  );
}
