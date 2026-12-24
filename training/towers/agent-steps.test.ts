import { describe, expect, it } from "vitest";
import { chatSteps, responseSteps } from "./agent-steps-fetch";

describe("agent steps", () => {
  it("reads a thought, its command and the result from chat turns", () => {
    const steps = chatSteps([
      { role: "system", content: "Rules" }, { role: "user", content: "Fix the bug" },
      { role: "assistant", content: "THOUGHT: look around\n\n```bash\nls -la\n```" }, { role: "user", content: "<returncode>2</returncode>\n<output>\nno folder\n</output>" },
      { role: "assistant", content: "```bash\ncat a.py\n```" }, { role: "user", content: "<returncode>0</returncode>\n<output>\nx = 1\n</output>" },
      { role: "assistant", content: "diff --git a/a.py b/a.py" },
    ]);
    expect(steps.map(({ command, failed }) => [command, failed])).toEqual([["ls -la", true], ["cat a.py", false]]);
    expect(steps[0]!.think).toBe("THOUGHT: look around");
    expect(steps[1]!.output).toContain("x = 1");
  });

  it("joins every command and result of one response", () => {
    const steps = responseSteps([
      { role: "user", content: "Fix the bug" },
      { object: "response", output: [{ type: "message", content: [{ text: "Checking" }] }], extra: { actions: [{ command: "ls" }, { command: "pwd" }] } },
      { type: "function_call_output", extra: { raw_output: "a.py", returncode: 0 } }, { type: "function_call_output", extra: { raw_output: "/app", returncode: 1 } },
      { object: "response", output: [], extra: { actions: [{ command: "cat a.py" }] } }, { type: "function_call_output", extra: { raw_output: "Traceback (most recent call last)" } },
    ]);
    expect(steps).toHaveLength(2);
    expect(steps[0]).toMatchObject({ think: "Checking", command: "ls\npwd", output: "a.py/app", failed: true });
    expect(steps[1]!.failed).toBe(true);
  });
});
