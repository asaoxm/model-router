"use client";

import * as Slider from "@radix-ui/react-slider";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Badge,
  Button,
  Card,
  Icon,
  IconButton,
  Menu,
  SideSheet,
  Skeleton,
  Tabs,
  TabsList,
  TabsTrigger,
  TextField,
  useSnackbar,
} from "@/components/ui";
import { EvidenceBadge, type Evidence } from "@/components/evidence-badge";
import { RoutingTraceView } from "@/components/routing-trace";
import { streamChat } from "@/lib/api/chat";
import { apiGet, USE_MOCKS } from "@/lib/api/client";
import { useDeleteLabel, useRecommendRouting, useRequest, useSaveLabel } from "@/lib/api/queries";
import { requestSchema, type ChatMessage } from "@/lib/api/schemas";
import { clearHandoff, readHandoff } from "@/features/guide/handoff";
import { useLocalSetting } from "@/lib/hooks/use-local-setting";
import { useWindowSizeClass } from "@/lib/hooks/use-media-query";
import { formatCost, formatLatency } from "@/lib/utils/format";
import { cn } from "@/lib/utils/cn";
import { COMPARE_TOP_LIMIT, pickShortlist } from "./compare-top";
import { Markdown } from "./markdown";
import { ModelPicker, modelLabel } from "./model-picker";
import { AiGrade } from "./ai-grade";
import { PromptOptimizer } from "./prompt-optimizer";
import { PromptHistorySheet } from "./prompt-history";
import { PromptTestSheet } from "./prompt-test";

const STORAGE_KEY = "mr.playground.v1";

type ReplyStatus = "streaming" | "done" | "error";

interface Reply {
  content: string;
  status: ReplyStatus;
  model?: string;
  provider?: string;
  /** Provider option the column pinned, kept for the pick label. */
  providerId?: string;
  latencyMs?: number;
  costUsd?: number;
  generationId?: string;
  error?: string;
}

interface Column {
  id: string;
  model: string;
  /** Set by "Compare top 3": the shortlisted provider option, pinned without fallbacks. */
  providerId?: string;
  /** Set by "Compare top 3": why the shortlist chose this model. */
  evidence?: Evidence;
}

interface Turn {
  id: string;
  prompt: string;
  replies: Record<string, Reply>;
  /** Column id of the reply the user picked as best in a comparison. */
  winner?: string;
}

interface PlaygroundState {
  columns: Column[];
  turns: Turn[];
  compare: boolean;
  systemPrompt: string;
  temperature: number;
  maxTokens: number;
}

const INITIAL: PlaygroundState = {
  columns: [{ id: "a", model: USE_MOCKS ? "auto" : "router/smart" }],
  turns: [],
  compare: false,
  systemPrompt: "",
  temperature: 1,
  maxTokens: 1024,
};

function sanitize(value: PlaygroundState): PlaygroundState {
  return {
    ...INITIAL,
    ...value,
    columns: value.columns.length > 0 ? value.columns.slice(0, 3) : INITIAL.columns,
    turns: value.turns.map((turn) => ({
      ...turn,
      replies: Object.fromEntries(
        Object.entries(turn.replies).map(([key, reply]) => [
          key,
          reply.status === "streaming"
            ? { ...reply, status: "error" as const, error: "Interrupted when the page closed." }
            : reply,
        ]),
      ),
    })),
  };
}

function historyFor(turns: Turn[], columnId: string): ChatMessage[] {
  const messages: ChatMessage[] = [];
  for (const turn of turns) {
    messages.push({ role: "user", content: turn.prompt });
    const reply = turn.replies[columnId];
    if (reply?.content) messages.push({ role: "assistant", content: reply.content });
  }
  return messages.slice(-8);
}

export function PlaygroundView() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const size = useWindowSizeClass();
  const { show } = useSnackbar();
  const recommend = useRecommendRouting();
  const saveLabel = useSaveLabel();
  const deleteLabel = useDeleteLabel();

  const { value: stored, hydrated } = useLocalSetting<PlaygroundState>(STORAGE_KEY, INITIAL);
  const [local, setLocal] = useState<PlaygroundState | null>(null);
  const [draft, setDraft] = useState(readHandoff);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [testOpen, setTestOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [whyFor, setWhyFor] = useState<Reply | null>(null);
  const [activeColumnId, setActiveColumnId] = useState("a");
  const controllers = useRef(new Map<string, AbortController>());
  const endRef = useRef<HTMLDivElement>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null);

  // The saved conversation is an external store; ?model= and ?new= are applied
  // on top of it without copying state during an effect.
  const baseline = useMemo(() => {
    let next = sanitize(stored);
    const modelParam = searchParams.get("model");
    const isNew = searchParams.get("new") === "1";
    if (modelParam) {
      next = { ...next, columns: [{ ...next.columns[0]!, model: modelParam }, ...next.columns.slice(1)] };
    }
    if (isNew) next = { ...next, turns: [] };
    return next;
  }, [stored, searchParams]);

  const state = local ?? baseline;

  const setState = useCallback(
    (updater: (prev: PlaygroundState) => PlaygroundState) => setLocal((prev) => updater(prev ?? baseline)),
    [baseline],
  );

  // The guide's prompt is now in the composer, so a reload must not bring it back.
  useEffect(clearHandoff, []);

  useEffect(() => {
    if (!local) return;
    const timer = window.setTimeout(() => {
      try {
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(local));
      } catch {
        // ignore storage pressure
      }
    }, 600);
    return () => window.clearTimeout(timer);
  }, [local]);

  useEffect(() => {
    if (searchParams.get("model") || searchParams.get("new") === "1") router.replace("/dashboard/playground");
  }, [router, searchParams]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: "end" });
  }, [state.turns.length]);

  const streaming = useMemo(
    () => Object.values(state.turns.at(-1)?.replies ?? {}).some((reply) => reply.status === "streaming"),
    [state.turns],
  );

  const updateReply = useCallback((turnId: string, columnId: string, patch: Partial<Reply>) => {
    setState((prev) => ({
      ...prev,
      turns: prev.turns.map((turn) =>
        turn.id === turnId
          ? {
              ...turn,
              replies: {
                ...turn.replies,
                // Patch over the existing reply: finishing a stream must keep its text.
                [columnId]: { ...turn.replies[columnId], ...patch },
              },
            }
          : turn,
      ),
    }));
  }, [setState]);

  const runColumn = useCallback(
    async (turnId: string, column: Column, prompt: string, history: Turn[], signal: AbortSignal) => {
      updateReply(turnId, column.id, { content: "", status: "streaming", error: undefined });
      try {
        const response = await streamChat({
          model: column.model,
          messages: [...historyFor(history, column.id), { role: "user", content: prompt }],
          systemPrompt: state.systemPrompt,
          temperature: state.temperature,
          maxTokens: state.maxTokens,
          ...(column.providerId ? { providerId: column.providerId } : {}),
          signal,
          onToken: (token) =>
            setState((prev) => ({
              ...prev,
              turns: prev.turns.map((turn) =>
                turn.id === turnId
                  ? {
                      ...turn,
                      replies: {
                        ...turn.replies,
                        [column.id]: {
                          ...(turn.replies[column.id] ?? { content: "", status: "streaming" }),
                          content: (turn.replies[column.id]?.content ?? "") + token,
                        },
                      },
                    }
                  : turn,
              ),
            })),
        });

        let detail: { servedModel: string; providerName: string; latencyMs: number; costUsd: number } | null = null;
        if (response.generationId) {
          try {
            const record = await apiGet(`/requests/${encodeURIComponent(response.generationId)}`, requestSchema);
            detail = {
              servedModel: record.servedModel,
              providerName: record.providerName,
              latencyMs: record.latencyMs,
              costUsd: record.costUsd,
            };
          } catch {
            // Keep the reply even if the trace cannot be fetched.
          }
        }
        updateReply(turnId, column.id, {
          status: "done",
          model: detail?.servedModel ?? response.model ?? column.model,
          provider: detail?.providerName,
          ...(column.providerId ? { providerId: column.providerId } : {}),
          latencyMs: detail?.latencyMs,
          costUsd: detail?.costUsd,
          generationId: response.generationId ?? undefined,
        });
      } catch (error) {
        if ((error as Error).name === "AbortError") {
          updateReply(turnId, column.id, { status: "done" });
          return;
        }
        updateReply(turnId, column.id, {
          status: "error",
          error: error instanceof Error && error.message ? error.message : "The gateway couldn't answer. Try again.",
        });
      } finally {
        controllers.current.delete(`${turnId}:${column.id}`);
      }
    },
    [setState, state.maxTokens, state.systemPrompt, state.temperature, updateReply],
  );

  const send = async (columnsOverride?: Column[]) => {
    const prompt = draft.trim();
    if (!prompt || streaming) return;

    const activeColumns = columnsOverride ?? (state.compare ? state.columns : [state.columns[0]!]);
    const turnId = crypto.randomUUID();
    const history = state.turns;
    setState((prev) => ({
      ...prev,
      turns: [
        ...prev.turns,
        {
          id: turnId,
          prompt,
          replies: Object.fromEntries(
            activeColumns.map((column) => [column.id, { content: "", status: "streaming" as const }]),
          ),
        },
      ],
    }));
    setDraft("");

    await Promise.all(
      activeColumns.map((column) => {
        const controller = new AbortController();
        controllers.current.set(`${turnId}:${column.id}`, controller);
        return runColumn(turnId, column, prompt, history, controller.signal);
      }),
    );
  };

  const stop = () => {
    controllers.current.forEach((controller) => controller.abort());
    controllers.current.clear();
  };

  const retry = (turn: Turn, column: Column) => {
    if (turn.winner === column.id) setWinner(turn.id, undefined);
    const history = state.turns.slice(0, state.turns.findIndex((candidate) => candidate.id === turn.id));
    const controller = new AbortController();
    controllers.current.set(`${turn.id}:${column.id}`, controller);
    void runColumn(turn.id, column, turn.prompt, history, controller.signal);
  };

  /**
   * Asks the static router for its shortlist on the current draft, opens the
   * top models side by side with their provider pinned, and sends the draft
   * to all of them.
   */
  const compareTop = async () => {
    const prompt = draft.trim();
    if (!prompt || streaming || recommend.isPending) return;
    let picks;
    try {
      picks = pickShortlist(
        await recommend.mutateAsync({
          prompt,
          inputModalities: ["text"],
          usesTools: false,
          structuredOutput: false,
          max_tokens: state.maxTokens,
          // The answers here are single replies, whatever the task.
          work: "chat",
        }),
      );
    } catch {
      show({ message: "Couldn't get the shortlist. Try again." });
      return;
    }
    if (picks.length < 2) {
      show({
        message:
          picks.length === 1
            ? "Only one ready model fits this prompt. Add a provider key to compare more."
            : "No ready model fits this prompt. Add a provider key to compare.",
      });
      return;
    }
    const columns: Column[] = picks.map((pick, index) => ({
      id: String.fromCharCode(97 + index),
      model: pick.modelId,
      providerId: pick.providerId,
      evidence: pick.evidence,
    }));
    setState((prev) => ({ ...prev, compare: true, columns }));
    setActiveColumnId("a");
    await send(columns);
  };

  const setWinner = (turnId: string, columnId: string | undefined) => {
    const turn = state.turns.find((candidate) => candidate.id === turnId);
    if (turn) syncLabel(turn, columnId && turn.winner !== columnId ? columnId : undefined);
    setState((prev) => ({
      ...prev,
      turns: prev.turns.map((turn) => {
        if (turn.id !== turnId) return turn;
        const { winner: _previous, ...rest } = turn;
        void _previous;
        return columnId && turn.winner !== columnId ? { ...rest, winner: columnId } : rest;
      }),
    }));
  };

  /**
   * Mirrors a pick to the server so it can shape recommendations. The pick
   * stays in this browser even if the server can't save it.
   */
  const syncLabel = (turn: Turn, winnerColumnId: string | undefined) => {
    if (!winnerColumnId) {
      if (turn.winner) deleteLabel.mutate(turn.id, { onError: () => undefined });
      return;
    }
    const answered = Object.entries(turn.replies).filter(([, reply]) => reply.status === "done" && reply.model);
    const candidates = answered.map(([, reply]) => ({
      modelId: reply.model!,
      ...(reply.providerId ? { providerId: reply.providerId } : {}),
    }));
    const winner = turn.replies[winnerColumnId]?.model;
    const concrete = candidates.every((candidate) => !candidate.modelId.startsWith("router/"));
    const distinct = new Set(candidates.map((candidate) => candidate.modelId)).size === candidates.length;
    if (!winner || candidates.length < 2 || !concrete || !distinct) {
      show({ message: "Pick saved in this browser. Picks between routes or the same model don't train recommendations." });
      return;
    }
    saveLabel.mutate(
      { id: turn.id, prompt: turn.prompt, candidates, winnerModelId: winner },
      { onError: () => show({ message: "Couldn't save your pick on the server. It's kept in this browser." }) },
    );
  };

  const newChat = () => {
    stop();
    setState((prev) => ({ ...prev, turns: [] }));
  };

  const toggleCompare = () => {
    setState((prev) => {
      if (prev.compare) return { ...prev, compare: false };
      const columns = [...prev.columns];
      if (columns.length < 2) columns.push({ id: "b", model: "cheapest" });
      return { ...prev, compare: true, columns };
    });
  };

  const addColumn = () => {
    setState((prev) => {
      if (prev.columns.length >= 3) return prev;
      const nextId = String.fromCharCode(97 + prev.columns.length);
      return { ...prev, columns: [...prev.columns, { id: nextId, model: "fastest" }] };
    });
  };

  const setColumnModel = (columnId: string, model: string) => {
    setState((prev) => ({
      ...prev,
      // A hand-picked model routes normally: drop any shortlist provider pin.
      columns: prev.columns.map((column) => (column.id === columnId ? { id: column.id, model } : column)),
    }));
  };

  const activeColumn = state.columns.find((column) => column.id === activeColumnId) ?? state.columns[0]!;
  const gridColumns = state.compare && size !== "compact" ? state.columns : [activeColumn];

  return (
    <div className="flex min-h-[calc(100dvh-148px)] flex-col">
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <div className="min-w-0">
          <ModelPicker
            value={activeColumn.model}
            onChange={(model) => setColumnModel(activeColumn.id, model)}
            compact
          />
        </div>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <Button
            variant={state.compare ? "tonal" : "outlined"}
            size="sm"
            icon="view_column"
            aria-pressed={state.compare}
            onClick={toggleCompare}
          >
            Compare
          </Button>
          <Menu
            trigger={<IconButton icon="more_vert" label="More playground options" size="sm" />}
            items={[
              { label: "System prompt, temperature…", icon: "tune", onSelect: () => setSettingsOpen(true) },
              { label: "Improve prompt", icon: "fact_check", onSelect: () => setTestOpen(true) },
              { label: "Prompt history", icon: "history", onSelect: () => setHistoryOpen(true) },
              { label: "New chat", icon: "add_comment", onSelect: newChat, separatorBefore: true },
            ]}
          />
        </div>
      </div>

      {state.compare ? (
        size === "compact" ? (
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <Tabs value={activeColumn.id} onValueChange={setActiveColumnId}>
              <TabsList aria-label="Compare columns">
                {state.columns.map((column) => (
                  <TabsTrigger key={column.id} value={column.id}>
                    {modelLabel(column.model)}
                  </TabsTrigger>
                ))}
              </TabsList>
            </Tabs>
            {state.columns.length < 3 ? (
              <Button size="sm" variant="text" icon="add" onClick={addColumn}>
                Add column
              </Button>
            ) : null}
          </div>
        ) : (
          <div
            className="mb-3 grid gap-3"
            style={{ gridTemplateColumns: `repeat(${state.columns.length}, minmax(0, 1fr))` }}
          >
            {state.columns.map((column) => (
              <div key={column.id} className="flex items-center gap-2">
                <ModelPicker value={column.model} onChange={(model) => setColumnModel(column.id, model)} compact />
                {state.columns.length > 1 ? (
                  <IconButton
                    icon="close"
                    size="sm"
                    label={`Remove ${modelLabel(column.model)} column`}
                    onClick={() =>
                      setState((prev) => ({
                        ...prev,
                        columns: prev.columns.filter((candidate) => candidate.id !== column.id),
                      }))
                    }
                  />
                ) : null}
              </div>
            ))}
            {state.columns.length < 3 ? (
              <Button size="sm" variant="text" icon="add" onClick={addColumn}>
                Add column
              </Button>
            ) : null}
          </div>
        )
      ) : null}

      <div className="m3-scroll flex-1 space-y-6 overflow-y-auto pb-4">
        {!hydrated ? (
          <div className="space-y-3">
            <Skeleton className="h-16" />
            <Skeleton className="h-24" />
          </div>
        ) : state.turns.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-16 text-center">
            <Icon name="forum" size={40} className="text-on-surface-variant" />
            <p className="mt-3 type-title-medium text-on-surface">Ask anything</p>
            <p className="mt-1 max-w-sm type-body-medium text-on-surface-variant">
              Requests go through your routing rules. You can always ask why a model was chosen.
            </p>
          </div>
        ) : (
          state.turns.map((turn) => (
            <div key={turn.id} className="space-y-3">
              <div className="flex justify-end">
                <div className="max-w-[85%] rounded-2xl rounded-br-sm bg-primary-container px-4 py-2.5 type-body-large text-on-primary-container">
                  {turn.prompt}
                </div>
              </div>
              <div
                className="grid gap-3"
                style={{ gridTemplateColumns: `repeat(${gridColumns.length}, minmax(0, 1fr))` }}
              >
                {gridColumns.map((column) => {
                  const reply = turn.replies[column.id];
                  const replies = Object.values(turn.replies);
                  const canPick =
                    state.compare &&
                    replies.length >= 2 &&
                    replies.every((candidate) => candidate.status !== "streaming") &&
                    reply?.status === "done" &&
                    Boolean(reply.content);
                  return (
                    <ReplyCard
                      key={column.id}
                      reply={reply}
                      column={column}
                      compare={state.compare}
                      canPick={canPick}
                      picked={turn.winner === column.id}
                      onPick={() => setWinner(turn.id, column.id)}
                      onCopy={() => {
                        if (!reply?.content) return;
                        void navigator.clipboard
                          .writeText(reply.content)
                          .then(() => show({ message: "Reply copied" }))
                          .catch(() => show({ message: "Copy failed. Select the text instead." }));
                      }}
                      onRetry={() => retry(turn, column)}
                      onWhy={() => reply && setWhyFor(reply)}
                    />
                  );
                })}
              </div>
              {state.compare ? <TurnGrade turn={turn} columns={gridColumns} onUse={(columnId) => setWinner(turn.id, columnId)} /> : null}
            </div>
          ))
        )}
        <div ref={endRef} />
      </div>

      <div className="sticky bottom-0 border-t border-outline-variant/60 bg-surface pt-3">
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void send();
          }}
          className="flex items-end gap-2"
        >
          <label htmlFor="playground-composer" className="sr-only">
            Message
          </label>
          <textarea
            id="playground-composer"
            ref={composerRef}
            value={draft}
            rows={1}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                void send();
              }
            }}
            placeholder="Message…"
            className="m3-scroll max-h-40 min-h-12 w-full resize-none rounded-2xl border border-outline-variant bg-surface-container-lowest px-4 py-3 type-body-large text-on-surface outline-none placeholder:text-on-surface-variant focus:border-primary"
          />
          {streaming ? (
            <Button variant="outlined" onClick={stop} icon="stop" type="button">
              Stop
            </Button>
          ) : (
            <Button type="submit" icon="send" disabled={!draft.trim()}>
              Send
            </Button>
          )}
        </form>
        <div className="flex flex-wrap items-center justify-between gap-x-2">
          <p className="type-label-medium text-on-surface-variant">
            Enter sends, Shift + Enter adds a line.
          </p>
          <div className="flex flex-wrap items-center gap-x-1">
            <Button
              variant="text"
              size="lg"
              className="px-3"
              icon="view_column"
              disabled={!hydrated || streaming || recommend.isPending || !draft.trim()}
              onClick={() => void compareTop()}
            >
              {recommend.isPending ? "Finding models…" : `Compare top ${COMPARE_TOP_LIMIT}`}
            </Button>
            <PromptOptimizer
            draft={draft}
            maxTokens={state.maxTokens}
            disabled={!hydrated || streaming}
            onApply={(prompt) => {
              setDraft(prompt);
              requestAnimationFrame(() => composerRef.current?.focus());
            }}
          />
          </div>
        </div>
      </div>

      <SideSheet
        open={settingsOpen}
        onOpenChange={setSettingsOpen}
        title="Playground settings"
        description="These apply to this browser only."
      >
        <div className="space-y-6">
          <div>
            <label htmlFor="system-prompt" className="mb-1.5 block type-label-large text-on-surface-variant">
              System prompt
            </label>
            <textarea
              id="system-prompt"
              rows={4}
              value={state.systemPrompt}
              onChange={(event) => setState((prev) => ({ ...prev, systemPrompt: event.target.value }))}
              placeholder="You are a concise assistant."
              className="m3-scroll w-full resize-y rounded-field border border-outline bg-surface px-3 py-2 type-body-large text-on-surface outline-none focus:border-primary"
            />
          </div>

          <div>
            <div className="mb-2 flex items-center justify-between">
              <label htmlFor="temperature" className="type-label-large text-on-surface-variant">
                Temperature
              </label>
              <span className="type-body-medium text-on-surface">{state.temperature.toFixed(1)}</span>
            </div>
            <Slider.Root
              id="temperature"
              min={0}
              max={2}
              step={0.1}
              value={[state.temperature]}
              onValueChange={([value]) => setState((prev) => ({ ...prev, temperature: value ?? 1 }))}
              className="relative flex h-6 w-full touch-none select-none items-center"
              aria-label="Temperature"
            >
              <Slider.Track className="relative h-1 w-full rounded-pill bg-surface-container-highest">
                <Slider.Range className="absolute h-full rounded-pill bg-primary" />
              </Slider.Track>
              <Slider.Thumb className="block h-5 w-5 rounded-full border-2 border-primary bg-surface shadow-sm" />
            </Slider.Root>
            <p className="mt-1 type-label-medium text-on-surface-variant">Lower is more predictable.</p>
          </div>

          <TextField
            label="Max tokens"
            type="number"
            min={1}
            max={32000}
            value={state.maxTokens}
            onChange={(event) => setState((prev) => ({ ...prev, maxTokens: Number(event.target.value) || 1 }))}
          />

          <Button variant="tonal" onClick={newChat} icon="add_comment" className="w-full">
            Start a new chat
          </Button>
        </div>
      </SideSheet>

      <PromptTestSheet
        open={testOpen}
        onOpenChange={setTestOpen}
        draft={draft}
        model={activeColumn.model}
        onApply={(prompt) => {
          setDraft(prompt);
          setTestOpen(false);
        }}
      />

      <PromptHistorySheet
        open={historyOpen}
        onOpenChange={setHistoryOpen}
        onApply={(prompt) => {
          setDraft(prompt);
          setHistoryOpen(false);
        }}
        onImprove={() => {
          setHistoryOpen(false);
          setTestOpen(true);
        }}
      />

      <WhySheet reply={whyFor} onClose={() => setWhyFor(null)} />
    </div>
  );
}

/** "Ask an AI grader" under a compared turn once two or more answers are done. */
function TurnGrade({ turn, columns, onUse }: { turn: Turn; columns: Column[]; onUse: (columnId: string) => void }) {
  const replies = Object.values(turn.replies);
  if (replies.some((reply) => reply.status === "streaming")) return null;
  const candidates = columns.flatMap((column) => {
    const reply = turn.replies[column.id];
    return reply?.status === "done" && reply.content
      ? [{ columnId: column.id, modelId: reply.model ?? column.model, label: modelLabel(reply.model ?? column.model), content: reply.content }]
      : [];
  });
  if (candidates.length < 2) return null;
  return <AiGrade prompt={turn.prompt} candidates={candidates} picked={turn.winner} onUse={onUse} />;
}

function ReplyCard({
  reply,
  column,
  compare,
  canPick,
  picked,
  onPick,
  onCopy,
  onRetry,
  onWhy,
}: {
  reply: Reply | undefined;
  column: Column;
  compare: boolean;
  canPick: boolean;
  picked: boolean;
  onPick: () => void;
  onCopy: () => void;
  onRetry: () => void;
  onWhy: () => void;
}) {
  if (!reply) return null;

  return (
    <Card variant="outlined" className={cn("flex flex-col", compare ? "p-3" : "p-4", picked && "border-primary")}>
      {compare ? (
        <div className="mb-2 flex items-center gap-2">
          <p className="min-w-0 truncate type-label-medium text-on-surface-variant">{modelLabel(column.model)}</p>
          {column.evidence ? <EvidenceBadge evidence={column.evidence} /> : null}
          {picked ? <Badge tone="primary">Your pick</Badge> : null}
        </div>
      ) : null}
      <div className="flex items-start gap-3">
        <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-surface-container-high text-on-surface-variant">
          <Icon name="auto_awesome" size={18} />
        </div>
        <div className="min-w-0 flex-1">
          <div aria-live="polite" className="min-w-0">
            {reply.content ? (
              <Markdown text={reply.content} />
            ) : reply.status === "streaming" ? (
              <p className="type-body-large text-on-surface-variant">Thinking…</p>
            ) : null}
            {reply.status === "streaming" ? (
              <span className="mt-1 inline-block h-4 w-0.5 animate-pulse bg-primary align-middle" />
            ) : null}
          </div>

          {reply.error ? <p className="mt-2 type-body-medium text-error">{reply.error}</p> : null}

          {reply.status === "done" ? (
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              {canPick ? (
                <Button
                  variant={picked ? "tonal" : "text"}
                  size="sm"
                  icon={picked ? "check_circle" : "thumb_up"}
                  aria-pressed={picked}
                  aria-label={`Best answer: ${modelLabel(column.model)}`}
                  onClick={onPick}
                >
                  Best answer
                </Button>
              ) : null}
              {reply.provider ? (
                <Badge tone="neutral">
                  {reply.model ? `${reply.model} · ` : ""}
                  {reply.provider}
                  {reply.latencyMs ? ` · ${formatLatency(reply.latencyMs)}` : ""}
                  {typeof reply.costUsd === "number" ? ` · ${formatCost(reply.costUsd)}` : ""}
                </Badge>
              ) : null}
              {reply.generationId ? (
                <Button variant="text" size="sm" onClick={onWhy}>
                  Why this model?
                </Button>
              ) : null}
              <Button variant="text" size="sm" icon="content_copy" onClick={onCopy} aria-label="Copy reply">
                Copy
              </Button>
              <Button variant="text" size="sm" icon="refresh" onClick={onRetry} aria-label="Retry reply">
                Retry
              </Button>
            </div>
          ) : reply.status === "error" ? (
            <Button variant="text" size="sm" icon="refresh" onClick={onRetry} className="mt-1">
              Retry
            </Button>
          ) : null}
        </div>
      </div>
    </Card>
  );
}

function WhySheet({ reply, onClose }: { reply: Reply | null; onClose: () => void }) {
  const request = useRequest(reply?.generationId ?? null);

  return (
    <SideSheet
      open={Boolean(reply)}
      onOpenChange={(open) => !open && onClose()}
      title="Why this model?"
      description="How the gateway picked a provider for this request."
      footer={
        <Link href={reply?.generationId ? `/dashboard/activity/${reply.generationId}` : "/dashboard/activity"}>
          <Button variant="text" trailingIcon="arrow_forward">
            Open in Activity
          </Button>
        </Link>
      }
    >
      {request.isLoading ? (
        <div className="space-y-3">
          <Skeleton className="h-20" />
          <Skeleton className="h-32" />
        </div>
      ) : request.data?.trace ? (
        <RoutingTraceView trace={request.data.trace} />
      ) : (
        <p className="type-body-medium text-on-surface-variant">
          This reply didn&apos;t include a routing trace. Try again from the playground.
        </p>
      )}
    </SideSheet>
  );
}
