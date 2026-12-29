import { describe, expect, it } from "vitest";
import { gapTask } from "./prompt-gap-set";

const question = "Ann buys 3 pens for school. Each pen costs $2. A book costs $15. How much does she pay in total?";
const answer = "The pens cost 3*2=<<3*2=6>>6.\nIn total 6+15=<<6+15=21>>21.\n#### 21";

describe("gap test set", () => {
  it("leaves out exactly the needed fact from one of the two drafts", () => {
    const task = gapTask("x/1", question, answer, "dev")!;
    const value = /\$?\d+/.exec(task.omitted)![0];
    expect(task.complete).toContain(value);
    expect(task.incomplete).not.toContain(value);
    for (const other of ["3 ", "$2", "$15"]) if (!task.omitted.includes(other)) expect(task.incomplete).toContain(other);
    expect(gapTask("x/1", question, answer, "dev")).toEqual(task);
  });

  it("skips a problem whose request also states a fact", () => {
    expect(gapTask("x/2", question.replace("in total", "for 4 sets"), answer, "dev")).toBeNull();
  });
});
