import { z } from "zod";
import { chatMessageSchema, scorerSpecSchema, taskCategorySchema, type ScorerSpec } from "../core/schemas";
import type { TaskDraft } from "../core/factory";

export const UPLOAD_LIMITS = { maxBytes: 5 * 1024 * 1024, maxTasks: 10_000 } as const;

export interface ParseResult {
  tasks: TaskDraft[];
  errors: { line: number; message: string }[];
  ignored: number;
}

export interface ParseOptions {
  defaultScorer?: ScorerSpec;
  maxTasks?: number;
  maxBytes?: number;
}

const draftSchema = z.object({
  messages: z.array(chatMessageSchema).min(1),
  category: taskCategorySchema.default("general"),
  scorer: scorerSpecSchema.optional(),
  expected: z.unknown().optional(),
  meta: z.record(z.string(), z.unknown()).optional(),
});

export function parseJsonl(text: string, options: ParseOptions = {}): ParseResult {
  const limit = enforceSize(text, options);
  if (limit) return limit.result;

  const result: ParseResult = { tasks: [], errors: [], ignored: 0 };
  const lines = text.split(/\r?\n/);
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!.trim();
    if (!line) continue;
    if (result.tasks.length >= (options.maxTasks ?? UPLOAD_LIMITS.maxTasks)) {
      result.ignored++;
      continue;
    }
    let row: unknown;
    try {
      row = JSON.parse(line);
    } catch {
      result.errors.push({ line: index + 1, message: "Not valid JSON." });
      continue;
    }
    const draft = normalizeRow(row, options);
    if (typeof draft === "string") {
      result.errors.push({ line: index + 1, message: draft });
      continue;
    }
    result.tasks.push(draft);
  }
  return result;
}

export function parseCsv(text: string, options: ParseOptions = {}): ParseResult {
  const limit = enforceSize(text, options);
  if (limit) return limit.result;

  const result: ParseResult = { tasks: [], errors: [], ignored: 0 };
  const rows = parseCsvRows(text);
  if (rows.length === 0) return result;

  const header = rows[0]!.map((cell) => cell.trim().toLowerCase());
  if (!header.includes("prompt") && !header.includes("messages")) {
    return { tasks: [], ignored: 0, errors: [{ line: 1, message: "Add a prompt or messages column." }] };
  }
  const column = (name: string) => header.indexOf(name);

  for (let index = 1; index < rows.length; index++) {
    const row = rows[index]!;
    if (row.every((cell) => !cell.trim())) continue;
    if (result.tasks.length >= (options.maxTasks ?? UPLOAD_LIMITS.maxTasks)) {
      result.ignored++;
      continue;
    }
    const record: Record<string, unknown> = {};
    const prompt = column("prompt") >= 0 ? row[column("prompt")] : undefined;
    const messages = column("messages") >= 0 ? row[column("messages")] : undefined;
    if (prompt) record.prompt = prompt;
    if (messages) record.messages = messages;
    if (column("expected") >= 0) record.expected = parseCell(row[column("expected")]!);
    if (column("category") >= 0 && row[column("category")]) record.category = row[column("category")]!.trim().toLowerCase();
    if (column("scorer") >= 0 && row[column("scorer")]!.trim()) {
      record.scorer = parseScorerCell(row[column("scorer")]!);
    }
    const draft = normalizeRow(record, options);
    if (typeof draft === "string") {
      result.errors.push({ line: index + 1, message: draft });
      continue;
    }
    result.tasks.push(draft);
  }
  return result;
}

export function parseUpload(text: string, format: "jsonl" | "csv", options: ParseOptions = {}): ParseResult {
  return format === "csv" ? parseCsv(text, options) : parseJsonl(text, options);
}

/** Detect the format from a filename or from the first non-space character. */
export function detectFormat(filename: string | undefined, text: string): "jsonl" | "csv" {
  if (filename?.toLowerCase().endsWith(".csv")) return "csv";
  if (filename?.toLowerCase().endsWith(".jsonl") || filename?.toLowerCase().endsWith(".json")) return "jsonl";
  return text.trimStart().startsWith("{") ? "jsonl" : "csv";
}

function normalizeRow(row: unknown, options: ParseOptions): TaskDraft | string {
  if (!row || typeof row !== "object") return "Each row must be a JSON object.";
  const record = row as Record<string, unknown>;
  let messages = record.messages;
  if (typeof messages === "string") {
    try {
      messages = JSON.parse(messages);
    } catch {
      return "The messages column must be JSON.";
    }
  }
  if (!messages) {
    if (typeof record.prompt !== "string" || !record.prompt.trim()) {
      return "Add a prompt or messages field.";
    }
    messages = [{ role: "user", content: record.prompt }];
  }
  const candidates = { ...record, messages, scorer: record.scorer ?? options.defaultScorer ?? { kind: "none" } };
  const parsed = draftSchema.safeParse(candidates);
  if (!parsed.success) return parsed.error.issues[0]?.message ?? "Invalid task.";
  return parsed.data;
}

function parseScorerCell(value: string): unknown {
  const text = value.trim();
  if (text.startsWith("{")) {
    try {
      return JSON.parse(text);
    } catch {
      return { kind: "none" };
    }
  }
  if (text.startsWith("contains:")) return { kind: "contains", value: text.slice("contains:".length) };
  if (text.startsWith("regex:")) return { kind: "regex", pattern: text.slice("regex:".length) };
  return { kind: text };
}

function parseCell(value: string | undefined): unknown {
  if (value === undefined) return undefined;
  const text = value.trim();
  if (!text) return undefined;
  if (text === "true") return true;
  if (text === "false") return false;
  if (/^-?\d+(\.\d+)?$/.test(text)) return Number(text);
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/** RFC4180-style parser with quote escaping and embedded newlines. */
export function parseCsvRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i]!;
    if (quoted) {
      if (char === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          quoted = false;
        }
      } else {
        field += char;
      }
      continue;
    }
    if (char === '"') {
      quoted = true;
    } else if (char === ",") {
      row.push(field);
      field = "";
    } else if (char === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else if (char !== "\r") {
      field += char;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

function enforceSize(text: string, options: ParseOptions): { result: ParseResult } | null {
  const bytes = new TextEncoder().encode(text).length;
  const maxBytes = options.maxBytes ?? UPLOAD_LIMITS.maxBytes;
  if (bytes > maxBytes) {
    return {
      result: {
        tasks: [],
        ignored: 0,
        errors: [{ line: 0, message: `This file is ${(bytes / 1024 / 1024).toFixed(1)} MB; the limit is ${maxBytes / 1024 / 1024} MB.` }],
      },
    };
  }
  return null;
}
