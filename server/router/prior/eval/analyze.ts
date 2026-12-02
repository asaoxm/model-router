/**
 * Prompt and document analysis for the router prior eval wave.
 *
 * This is the "learn from what I give you" layer: it accepts a raw prompt and/or
 * uploaded documents (markdown, JSON, code fences, lists, tables) and normalizes
 * them into the same feature shapes the router and prior already consume:
 * `ClassifierFeatures`, prior `QueryFeatures`, and a routing `RouteRequest`.
 *
 * It is intentionally small and deterministic. No inference runs here; structure
 * is rewritten into text and existing classifiers score it. No prompt text is
 * persisted by this module; callers own storage.
 */

import { classify, estimateTokens, type ClassifierFeatures, type TaskType } from "../../classify";
import { extractQuery, type QueryFeatures } from "../query";
import type { RouteRequest } from "../../stages";
import type { Category } from "../../../research/types";

/** One normalized document the caller uploaded or pasted. */
export interface Document {
  name: string;
  kind: DocumentKind;
  text: string;
  summary: DocumentSummary;
}

export type DocumentKind =
  | "markdown"
  | "json"
  | "code"
  | "list"
  | "table"
  | "plain";

export interface DocumentSummary {
  estimatedTokens: number;
  hasCodeFences: boolean;
  hasJson: boolean;
  hasTableLikeStructure: boolean;
  detectedTaskHints: TaskType[];
}


export interface AnalyzedContext {
  text: string;
  features: ClassifierFeatures;
  query: QueryFeatures;
  documents: Document[];
  combinedTokenEstimate: number;
  signals: ContextSignals;
}

export interface ContextSignals {
  hasTools: boolean;
  hasJsonSchema: boolean;
  hasImages: boolean;
  likelySchemaPayload: boolean;
}

const MAX_ROUTING_TEXT_LENGTH = 400_000;

export function analyzeContext(input: {
  primary: string;
  documents?: Document[];
  schemaAware?: boolean;
}): AnalyzedContext {
  const documents = input.documents ?? [];
  const normalizedDocuments = documents.map(normalizeDocument);
  const primary = normalizeText(input.primary);

  const parts: string[] = [primary];
  for (const doc of normalizedDocuments) parts.push(doc.text);

  const text = limitRoutingText(parts.join("\n\n"));
  const turns = 1;
  const signals = signalsFromDocuments(normalizedDocuments);

  const features = classify({
    messages: [{ role: "user", content: text }],
    hasTools: signals.hasTools,
    hasJsonSchema: signals.hasJsonSchema,
    hasImages: signals.hasImages,
  });

  const query = extractQuery({
    text,
    promptTokens: features.promptTokensEst,
    turns,
    hasTools: features.hasTools,
    hasImages: features.hasImages,
    hasJsonSchema: features.hasJsonSchema,
    taskType: features.taskType,
  });

  return {
    text,
    features,
    query,
    documents: normalizedDocuments,
    combinedTokenEstimate: estimateTokens(text) + features.promptTokensEst,
    signals,
  };
}

function normalizeDocument(doc: Document): Document {
  const text = normalizeText(doc.text);
  return {
    ...doc,
    text,
    summary: documentSummary(doc.text),
  };
}

function normalizeText(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";

  const kind = detectKind(trimmed);

  if (kind === "json") return normalizeJson(trimmed);
  if (kind === "code") return normalizeCode(trimmed);
  if (kind === "table") return normalizeTable(trimmed);
  if (kind === "markdown") return normalizeMarkdown(trimmed);

  return trimmed;
}

function detectKind(text: string): DocumentKind {
  const trimmed = text.trim();
  if (looksLikeJson(trimmed)) return "json";
  if (looksLikeCode(trimmed)) return "code";
  if (looksLikeTable(trimmed)) return "table";
  if (looksLikeMarkdown(trimmed)) return "markdown";
  if (looksLikeList(trimmed)) return "list";
  return "plain";
}

function looksLikeJson(text: string): boolean {
  const stripped = stripFrontMatterAndFences(text).trim();
  if (!stripped) return false;
  if (!(stripped.startsWith("{") || stripped.startsWith("["))) return false;
  try {
    JSON.parse(stripped);
    return true;
  } catch {
    return false;
  }
}

function looksLikeCode(text: string): boolean {
  const stripped = stripFrontMatterAndFences(text);
  const codey = /\b(function|const|let|class|def|import|return|SELECT|FROM|async|await)\b/.test(stripped);
  const fenced = /```/.test(text);
  return codey || fenced;
}

function looksLikeTable(text: string): boolean {
  const lines = text.split("\n").filter((line) => line.trim().length > 0);
  if (lines.length < 2) return false;
  const rowDelimited = lines.filter(
    (line) => line.includes("|") || /^\s*[\-:]+\s*$/.test(line),
  );
  return rowDelimited.length >= 2 && lines.length / rowDelimited.length >= 0.6;
}

function looksLikeMarkdown(text: string): boolean {
  return /[#>*\-`()]/.test(text);
}

function looksLikeList(text: string): boolean {
  return /^\s*([-*+]|\d+\.)/m.test(text);
}

function stripFrontMatterAndFences(text: string): string {
  let out = text;

  out = out.replace(/```[\s\S]*?^```/m, (match) => {
    if (/```json/.test(match) || /```yaml/.test(match) || /```python/.test(match)) {
      return extractCodeBlock(match);
    }
    return "\ncode block\n";
  });

  out = out.replace(/^---[\s\S]*?^---\s*\n/m, "");

  return out;
}

function extractCodeBlock(fenceBlock: string): string {
  const lines = fenceBlock.split("\n");
  const body = lines.slice(1, lines.length - 1).join("\n");
  return body.trim() || "code block";
}

function normalizeJson(text: string): string {
  let parsed: unknown;
  try {
    const stripped = stripFrontMatterAndFences(text).trim();
    parsed = JSON.parse(stripped);
  } catch {
    return "json payload (unparseable)";
  }

  if (isLikelySchema(parsed)) {
    return `json schema: ${summarizeSchema(parsed)}`;
  }

  return `json object: ${truncateJsonSummary(serializeJsonSummary(parsed))}`;
}

function isLikelySchema(value: unknown): boolean {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record);
  if (keys.length === 0) return false;

  const typedKeys = keys.filter((key) => {
    const v = record[key];
    return typeof v === "object" && v !== null && "type" in v;
  });

  return typedKeys.length === keys.length || typedKeys.length >= Math.min(2, keys.length);
}

function summarizeSchema(value: unknown): string {
  if (typeof value !== "object" || value === null) return "unknown";
  const record = value as Record<string, unknown>;
  const fields = Object.entries(record)
    .map(([key, v]) => {
      if (typeof v !== "object" || v === null) return key;
      const inner = v as Record<string, unknown>;
      const type = inner.type ?? (Array.isArray(inner.items) ? "array" : "object");
      return `${key}: ${type}`;
    })
    .join(", ");
  return `schema(${fields || "no fields"})`;
}

function serializeJsonSummary(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (value === null) return "null";
  if (Array.isArray(value)) {
    if (value.length === 0) return "[]";
    return `[${value.slice(0, 8).map(serializeJsonSummary).join(", ")}${value.length > 8 ? ", ..." : ""}]`;
  }
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record);
    if (keys.length === 0) return "{}";
    return `{${keys.slice(0, 12).map((k) => `${k}:${serializeJsonSummary(record[k])}`).join(", ")}${keys.length > 12 ? ", ..." : ""}}`;
  }
  return String(value);
}

function truncateJsonSummary(value: string): string {
  if (value.length <= 400) return value;
  return value.slice(0, 400) + "...";
}

function normalizeCode(text: string): string {
  let stripped = stripFrontMatterAndFences(text);
  if (!/```/.test(text)) {
    stripped = "code:\n" + stripped;
  }
  return stripped;
}

function normalizeTable(text: string): string {
  const rows = text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !/^[\-:]+$/.test(line))
    .map((line) =>
      line.replace(/^\||\|$/g, "").split("|").map((cell) => cell.trim()).join(" | "),
    )
    .join("\n");

  if (!rows) return "table:\n(empty)";
  return "table:\n" + rows;
}

function normalizeMarkdown(text: string): string {
  let out = text;
  out = out.replace(/#{1,6}\s+/g, "");
  out = out.replace(/\*\*(.*?)\*\*/g, "$1");
  out = out.replace(/\*(.*?)\*/g, "$1");
  out = out.replace(/`([^`]+)`/g, "code:$1");
  out = out.replace(/!\[([^\]]*)\]\([^)]*\)/g, "image:$1");
  out = out.replace(/\[([^\]]+)\]\([^)]*\)/g, "link:$1");
  return out;
}

function signalsFromDocuments(docs: Document[]): ContextSignals {
  let hasTools = false;
  let hasJsonSchema = false;
  let hasImages = false;
  let likelySchema = false;

  for (const doc of docs) {
    if (/tool_calls|function_call|plugins|mcp/i.test(doc.text)) hasTools = true;
    if (isLikelySchemaStrict(doc.text)) hasJsonSchema = true;
    if (/data:image\/|!\[[^\]]*\]\(|image:/.test(doc.text)) hasImages = true;
    if (isLikelySchema(detachedJson(doc.text))) likelySchema = true;
  }

  return {
    hasTools,
    hasJsonSchema: hasJsonSchema || likelySchema,
    hasImages,
    likelySchemaPayload: likelySchema,
  };
}

function isLikelySchemaStrict(text: string): boolean {
  try {
    const parsed = JSON.parse(stripFrontMatterAndFences(text).trim());
    return isLikelySchema(parsed);
  } catch {
    return false;
  }
}

function detachedJson(text: string): string {
  const match = text.match(/\{[\s\S]*\}/);
  return match ? match[0] : text;
}

function documentSummary(text: string): DocumentSummary {
  const normalized = normalizeText(text);
  const hasCodeFences = /```/.test(normalized);
  const hasJson = looksLikeJson(normalized);
  const hasTableLikeStructure = looksLikeTable(normalized);

  const hints: TaskType[] = [];
  if (/```/.test(text) || /\b(function|const|class|def|import|return)\b/.test(text)) hints.push("code");
  if (/[+\-*/=^∑∫√]/.test(text) || /\b(prove|theorem|derive|calculate|solve)\b/i.test(text)) hints.push("math");
  if (/\b(why|because|therefore|explain|step by step|reason|logic)\b/i.test(text)) hints.push("reasoning");
  if (/\b(summarize|summary|tl;dr|key points|condense)\b/i.test(text)) hints.push("summarization");
  if (/\b(what is|who|when|where|capital|how many|define)\b/i.test(text)) hints.push("knowledge");

  return {
    estimatedTokens: estimateTokens(normalized),
    hasCodeFences: hasCodeFences,
    hasJson: hasJson,
    hasTableLikeStructure: hasTableLikeStructure,
    detectedTaskHints: hints,
  };
}

function limitRoutingText(text: string): string {
  if (text.length <= MAX_ROUTING_TEXT_LENGTH) return text;
  return text.slice(0, MAX_ROUTING_TEXT_LENGTH) + "\n[...truncated for routing analysis...]";
}

export interface AnalyzedRoutingInput {
  model: string;
  primary: string;
  documents?: Document[];
  provider?: RouteRequest["provider"];
  maxTokens?: number;
  messageRole?: "user" | "assistant";
  taskOverride?: TaskType;
}

export function analyzedRequest(input: AnalyzedRoutingInput): RouteRequest {
  const ctx = analyzeContext({ primary: input.primary, documents: input.documents });

  return {
    model: input.model,
    provider: input.provider,
    max_tokens: input.maxTokens,
    messages: [{ role: input.messageRole ?? "user", content: ctx.text }],
    hasTools: ctx.signals.hasTools,
    hasJsonSchema: ctx.signals.hasJsonSchema,
    hasImages: ctx.signals.hasImages,
    taskOverride: input.taskOverride,
  };
}

/** Configured providers for local analysis when no real keys are set. */
export function configuredSet(catalog: { listProviders(): Array<{ id: string; kind: string }> }): Set<string> {
  const out = new Set<string>();
  for (const provider of catalog.listProviders()) {
    if (provider.kind === "local") out.add(provider.id);
  }
  return out;
}
