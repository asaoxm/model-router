"use client";

import { Button, Card, Chip, Select, useSnackbar } from "@/components/ui";
import { formatRelativeTime } from "@/lib/utils/format";
import type { useGuideTasks } from "./tasks";

const OUTCOMES = [["yes", "Yes"], ["partly", "Partly"], ["no", "No"]] as const;
const SHOWN = 5;

/** "Did it work?" for tasks whose prompt was used, newest first. */
export function RecentTasks({ history }: { history: ReturnType<typeof useGuideTasks> }) {
  const { show } = useSnackbar();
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
      <p className="type-body-medium text-on-surface-variant">Kept in this browser only.</p>
      <ul className="divide-y divide-outline-variant">
        {history.tasks.slice(0, SHOWN).map((task) => (
          <li key={task.id} className="space-y-2 py-3">
            <p className="break-words type-body-large text-on-surface">
              {task.title} <span className="type-label-medium text-on-surface-variant">{formatRelativeTime(task.at)}</span>
            </p>
            <div className="flex flex-wrap items-center gap-2" role="group" aria-label={`Did it work? ${task.title}`}>
              <span className="type-body-medium text-on-surface-variant">Did it work?</span>
              {OUTCOMES.map(([value, label]) => (
                <Chip key={value} selected={task.outcome === value} onClick={() => history.update(task.id, { outcome: task.outcome === value ? null : value })}>
                  {label}
                </Chip>
              ))}
              {task.outcome ? (
                <Select
                  size="sm"
                  label="Which model did you use?"
                  placeholder="Which model?"
                  value={task.used ?? ""}
                  onValueChange={(used) => history.update(task.id, { used })}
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
