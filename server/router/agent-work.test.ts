import { describe, expect, it } from "vitest";
import { isAgentTools } from "./agent-work";

const fn = (name: string) => ({ type: "function", function: { name } });

describe("agent tools", () => {
  it("recognises tools that run commands or change files", () => {
    for (const name of ["Bash", "bash", "Edit", "MultiEdit", "write_to_file", "replace_in_file", "execute_command", "run_terminal_cmd", "run_in_terminal",
      "insert_edit_into_file", "apply_patch", "shell", "run_shell_command", "str_replace_editor", "execute_bash", "edit_file", "mcp__fs__write_file"]) {
      expect(isAgentTools([fn("search"), fn(name)]), name).toBe(true);
    }
    expect(isAgentTools([{ type: "bash_20250124", name: "bash" }])).toBe(true);
  });

  it("leaves ordinary tools alone", () => {
    for (const name of ["get_weather", "edit_calendar_event", "write_email", "execute_query", "payment_terminal_status", "create_ticket", "read_file", "profile_update"]) {
      expect(isAgentTools([fn(name)]), name).toBe(false);
    }
    expect(isAgentTools([])).toBe(false);
    expect(isAgentTools([null, "bash", {}, { function: null }])).toBe(false);
  });
});
