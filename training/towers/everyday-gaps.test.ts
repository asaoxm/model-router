import { describe, expect, it } from "vitest";
import { everydayDraft, readTasks } from "./everyday-gaps";

describe("everyday gap test set", () => {
  const tasks = readTasks();
  it("has as many development as final requests of every kind", () => {
    expect(new Set(tasks.map(({ id }) => id)).size).toBe(64);
    for (const kind of ["when", "where", "which", "what"]) for (const split of ["dev", "final"]) expect(tasks.filter((task) => task.kind === kind && task.split === split)).toHaveLength(8);
  });
  it("changes one thing at a time", () => {
    const task = { ...tasks[0]!, full: "Meet at 3.", gap: "Say when to meet", extra: "Be brief." };
    expect(everydayDraft(task, "complete")).toBe("Meet at 3. Be brief.");
    expect(everydayDraft(task, "missing")).toBe("Say when to meet, Be brief.");
    expect(everydayDraft(task, "preference")).toBe("Meet at 3.");
  });
});
