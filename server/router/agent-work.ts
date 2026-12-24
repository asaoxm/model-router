/**
 * Tells a coding agent from a chat request that merely has tools. An agent sends tools that run
 * commands or change files, and the gateway then sees one request for each of its many steps.
 */
const RUNS_COMMANDS = /(?:^|_)(?:bash|shell|apply_patch|str_replace|text_editor|(?:execute|exec|run)_(?:command|cmd|terminal|in_terminal))(?:_|$)|^terminal$/;
const CHANGES_FILES = /^(?:edit|write|multi_edit|replace)$|(?:^|_)(?:edit|write|replace|create|patch|insert)_(?:[a-z]+_){0,2}files?(?:_|$)/;

function toolName(tool: unknown): string {
  if (tool === null || typeof tool !== "object") return "";
  const { function: fn, name, type } = tool as { function?: { name?: unknown } | null; name?: unknown; type?: unknown };
  const found = fn?.name ?? name ?? type;
  return typeof found === "string" ? found.slice(0, 100).replace(/([a-z])([A-Z])/g, "$1_$2").replace(/[^a-zA-Z0-9]+/g, "_").toLowerCase() : "";
}

export const isAgentTools = (tools: readonly unknown[]): boolean =>
  tools.map(toolName).some((name) => RUNS_COMMANDS.test(name) || CHANGES_FILES.test(name));
