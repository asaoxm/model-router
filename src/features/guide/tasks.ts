"use client";

import { z } from "zod";
import { workKindSchema } from "@/lib/api/schemas";
import { useLocalSetting } from "@/lib/hooks/use-local-setting";

const pickSchema = z.object({ id: z.string(), name: z.string() });
export const guideTaskSchema = z.object({
  id: z.string(),
  at: z.number(),
  /** The start of the draft, to recognise it by. */
  title: z.string(),
  work: workKindSchema,
  picks: z.array(pickSchema),
  asked: z.enum(["no", "answered", "skipped"]),
  outcome: z.enum(["yes", "partly", "no"]).nullable(),
  /** The model the user says they used; null when they did not say. */
  used: z.string().nullable(),
});
export type GuideTask = z.infer<typeof guideTaskSchema>;

const MAX_TASKS = 30;
const TITLE_CHARS = 90;
const NONE: GuideTask[] = [];

export const titleOf = (draft: string): string => {
  const text = draft.trim().replace(/\s+/g, " ");
  return text.length > TITLE_CHARS ? `${text.slice(0, TITLE_CHARS - 1)}…` : text;
};

/** Tasks whose prompt was copied or opened, kept in this browser. Each account has its own list. */
export function useGuideTasks(userId: string | null) {
  const { value, setValue, remove } = useLocalSetting<unknown>(userId ? `mr.guide.tasks.v1.${userId}` : "mr.guide.tasks.v1", NONE);
  const read = (raw: unknown): GuideTask[] => guideTaskSchema.array().safeParse(raw).data ?? [];
  return {
    tasks: read(value),
    /** Adds a task, or replaces the one with the same id. */
    save: (task: GuideTask) => setValue((old: unknown) => [task, ...read(old).filter(({ id }) => id !== task.id)].slice(0, MAX_TASKS)),
    update: (id: string, change: Partial<Pick<GuideTask, "outcome" | "used">>) =>
      setValue((old: unknown) => read(old).map((task) => task.id === id ? { ...task, ...change } : task)),
    clear: remove,
  };
}
