"use client";

import { Button, Card, Chip, Select, useSnackbar } from "@/components/ui";
import { formatRelativeTime } from "@/lib/utils/format";
import { useSaveGuideOutcome } from "@/lib/api/queries";
import type { GuideTask, useGuideTasks } from "./tasks";

const OUTCOMES = [["yes", "Yes"], ["partly", "Partly"], ["no", "No"]] as const;
const SHOWN = 5;

/** "Did it work?" for tasks whose prompt was used, newest first. */
export function RecentTasks({ history, saving }: { history: ReturnType<typeof useGuideTasks>; saving: boolean }) {
  const { show } = useSnackbar();
  const saveOutcome = useSaveGuideOutcome();
  const answer = (task: GuideTask, change: Partial<Pick<GuideTask, "outcome" | "used">>) => {
    history.update(task.id, change);
    // A task from before the person agreed is not on the server; the list here still has the answer.
    if (saving) saveOutcome.mutate({ id: task.id, outcome: task.outcome, used: task.used, ...change });
  };
  if (!history.tasks.length) return null;
  return (
    <Card>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="type-title-medium text-on-surface">Your recent tasks</h2>
        <Button
          variant="text"
          size="lg"
          onClick={() => {
            const old = history.tasks;
            history.clear();
            show({ message: "Tasks cleared", actionLabel: "Undo", onAction: () => { for (const task of [...old].reverse()) history.save(task); } });
          }}
        >
          Clear
        </Button>
      </div>
      <p className="type-body-medium text-on-surface-variant">{saving ? "This list is in this browser. Clearing it does not delete your saved tasks." : "Kept in this browser only."}</p>
      <ul className="divide-y divide-outline-variant">
        {history.tasks.slice(0, SHOWN).map((task) => (
          <li key={task.id} className="space-y-2 py-3">
            <p className="break-words type-body-large text-on-surface">
              {task.title} <span className="type-label-medium text-on-surface-variant">{formatRelativeTime(task.at)}</span>
            </p>
            <div className="flex flex-wrap items-center gap-2" role="group" aria-label={`Did it work? ${task.title}`}>
              <span className="type-body-medium text-on-surface-variant">Did it work?</span>
              {OUTCOMES.map(([value, label]) => (
                <Chip key={value} selected={task.outcome === value} onClick={() => answer(task, { outcome: task.outcome === value ? null : value })}>
                  {label}
                </Chip>
              ))}
              {task.outcome ? (
                <Select
                  size="sm"
                  label="Which model did you use?"
                  placeholder="Which model?"
                  value={task.used ?? ""}
                  onValueChange={(used) => answer(task, { used })}
                  options={[...task.picks.map(({ id, name }) => ({ value: id, label: name })), { value: "other", label: "Another model" }]}
                />
              ) : null}
            </div>
          </li>
        ))}
      </ul>
    </Card>
  );
}
