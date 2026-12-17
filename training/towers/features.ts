import type { CatalogEndpoint, Modality, ModelResearch } from "../../server/catalog/schema";
import { assessRequest, inspectMessageContent } from "../../server/router/assess";
import { classify } from "../../server/router/classify";
import { estimatePromptTokens } from "../../server/router/tokens";

export const TOWER_FEATURE_VERSION = "routerlm-tower-features-v1";

export const REQUEST_FEATURE_NAMES = [
  "promptTokensLog", "outputTokensLog", "hasOutputLimit", "turns", "hasImage", "hasAudio", "hasPdf", "hasVideo",
  "hasTools", "jsonObject", "jsonSchema", "structuredTextRequest", "codeFences", "mathSymbolRatio",
  "researchRecommended", "planningRecommended", "decompositionRecommended", "textTruncated",
] as const;

export const MODEL_FEATURE_NAMES = [
  "contextLog", "contextKnown", "outputLimitLog", "outputLimitKnown", "openWeights", "openWeightsKnown",
  "inputText", "inputImage", "inputAudio", "inputPdf", "inputVideo",
  "outputText", "outputImage", "outputAudio", "outputPdf", "outputVideo",
  "tools", "structuredOutput", "reasoning", "capabilitiesKnown",
] as const;

const DEFAULT_BUDGETS: TowerTextBudgets = { headCodePoints: 1_024, tailCodePoints: 384 };
const MAX_WINDOW = 32_768;

export interface TowerTextBudgets {
  headCodePoints: number;
  tailCodePoints: number;
}

export interface TowerRequest {
  messages: readonly { role: string; content: unknown }[];
  inputModalities?: readonly Modality[];
  tools?: readonly unknown[];
  response_format?: unknown;
  max_tokens?: number;
  max_completion_tokens?: number;
}

/** Keep head and tail separate so a tokenizer can reserve a budget for each. */
export interface TowerRequestProfile {
  version: typeof TOWER_FEATURE_VERSION;
  headText: string;
  tailText: string;
  features: readonly number[];
}

export interface TowerModelMetadata {
  contextLength: number;
  openWeights?: boolean;
  modalities: { input: readonly Modality[]; output: readonly Modality[] };
  research?: Pick<ModelResearch, "facts">;
}

export interface TowerEndpointMetadata {
  status: CatalogEndpoint["status"];
  supportedParameters: readonly string[];
  contextLength?: number;
  maxCompletionTokens?: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizedLog(value: number, ceiling: number): number {
  return Math.log1p(Math.min(value, ceiling)) / Math.log1p(ceiling);
}

function positiveLimit(value: unknown): number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : 0;
}

function validateBudgets({ headCodePoints, tailCodePoints }: TowerTextBudgets): void {
  if (![headCodePoints, tailCodePoints].every((size) => Number.isSafeInteger(size) && size >= 0)
    || headCodePoints + tailCodePoints < 1 || headCodePoints + tailCodePoints > MAX_WINDOW) {
    throw new RangeError(`Tower text windows must have a combined budget of 1 to ${MAX_WINDOW} Unicode code points.`);
  }
}

function windowText(text: string, { headCodePoints, tailCodePoints }: TowerTextBudgets) {
  let headEnd = 0;
  let remainingHead = headCodePoints;
  for (const character of text) {
    if (remainingHead === 0) break;
    headEnd += character.length;
    remainingHead--;
  }

  let tailStart = text.length;
  for (let remaining = tailCodePoints; remaining > 0 && tailStart > headEnd; remaining--) {
    const previous = text.charCodeAt(tailStart - 1);
    const beforePrevious = text.charCodeAt(tailStart - 2);
    const surrogatePair = previous >= 0xdc00 && previous <= 0xdfff && beforePrevious >= 0xd800 && beforePrevious <= 0xdbff;
    tailStart -= surrogatePair ? 2 : 1;
  }
  return { headText: text.slice(0, headEnd), tailText: text.slice(tailStart), truncated: headEnd < tailStart };
}

function joinedWindow(window: ReturnType<typeof windowText>): string {
  return window.headText + (window.truncated ? "\n" : "") + window.tailText;
}

function readMessage(content: unknown): ReturnType<typeof inspectMessageContent> {
  if (!Array.isArray(content)) return inspectMessageContent(content);
  const parts = content.filter((part): part is Record<string, unknown> => isRecord(part) && typeof part.type === "string");
  const inspected = inspectMessageContent(parts);
  const modalities = new Set(inspected.modalities);
  for (const part of parts) {
    if (part.type !== "file" && part.type !== "input_file") continue;
    const file = part.file ?? part.input_file ?? part;
    if (!isRecord(file)) continue;
    const { mime_type: mimeType, filename, file_data: fileData } = file;
    if ((typeof mimeType === "string" && /^image\//i.test(mimeType))
      || (typeof filename === "string" && /\.(png|jpe?g|webp|gif|avif|heic)$/i.test(filename))
      || (typeof fileData === "string" && /^data:image\//i.test(fileData.slice(0, 32)))) {
      modalities.add("image");
    }
  }
  return { text: inspected.text, modalities: [...modalities] };
}

export function profileTowerRequest(request: TowerRequest, budgets = DEFAULT_BUDGETS): TowerRequestProfile {
  validateBudgets(budgets);
  const modalities = new Set(request.inputModalities);
  const textParts: string[] = [];
  let latestUserText = "";
  let turns = 0;
  for (const message of request.messages) {
    const inspected = readMessage(message.content);
    textParts.push(inspected.text);
    for (const modality of inspected.modalities) modalities.add(modality);
    if (message.role === "user") {
      latestUserText = inspected.text;
      turns++;
    }
  }

  const text = textParts.join("\n");
  const window = windowText(text, budgets);
  const hasTools = Array.isArray(request.tools) && request.tools.length > 0;
  const formatType = isRecord(request.response_format) ? request.response_format.type : undefined;
  const maxOutput = positiveLimit(request.max_completion_tokens ?? request.max_tokens);
  const promptTokensEst = estimatePromptTokens(text, turns);
  const signals = classify({
    messages: [{ role: "user", content: joinedWindow(window) }],
    hasImages: modalities.has("image"), hasTools,
  });
  const assessment = assessRequest(
    [{ role: "user", content: joinedWindow(windowText(latestUserText, budgets)) }],
    { ...signals, promptTokensEst, turns },
    { modalities: [...modalities] },
  );

  const values = {
    promptTokensLog: normalizedLog(promptTokensEst, 2_000_000),
    outputTokensLog: normalizedLog(maxOutput, 1_000_000),
    hasOutputLimit: Number(maxOutput > 0),
    turns: Math.min(turns / 20, 1),
    hasImage: Number(modalities.has("image")),
    hasAudio: Number(modalities.has("audio")),
    hasPdf: Number(modalities.has("pdf")),
    hasVideo: Number(modalities.has("video")),
    hasTools: Number(hasTools),
    jsonObject: Number(formatType === "json_object"),
    jsonSchema: Number(formatType === "json_schema"),
    structuredTextRequest: Number(assessment.structuredOutput),
    codeFences: Math.min(signals.codeFenceCount / 4, 1),
    mathSymbolRatio: signals.mathSymbolRatio,
    researchRecommended: Number(assessment.research.recommended),
    planningRecommended: Number(assessment.planning.recommended),
    decompositionRecommended: Number(assessment.decomposition.recommended),
    textTruncated: Number(window.truncated),
  } satisfies Record<(typeof REQUEST_FEATURE_NAMES)[number], number>;

  return {
    version: TOWER_FEATURE_VERSION,
    headText: window.headText,
    tailText: window.tailText,
    features: REQUEST_FEATURE_NAMES.map((name) => values[name]),
  };
}

/** Use structural capability metadata. Catalog tier can encode a price fallback. */
export function profileTowerModel(model: TowerModelMetadata, endpoints: readonly TowerEndpointMetadata[] = []): readonly number[] {
  const facts = model.research?.facts;
  let endpointContext = 0;
  let endpointOutput = 0;
  const supported = new Set<string>();
  for (const endpoint of endpoints) {
    if (endpoint.status !== "active") continue;
    endpointContext = Math.max(endpointContext, positiveLimit(endpoint.contextLength));
    endpointOutput = Math.max(endpointOutput, positiveLimit(endpoint.maxCompletionTokens));
    for (const parameter of endpoint.supportedParameters) supported.add(parameter);
  }
  const context = positiveLimit(model.contextLength) || endpointContext;
  const outputLimit = positiveLimit(facts?.max_output_tokens) || endpointOutput;
  const knownCapabilities = [facts?.tools, facts?.json_schema_outputs, facts?.reasoning_mode_supported];
  const parameters = ["tools", "response_format", "reasoning"];
  const input = (modality: Modality) => Number(model.modalities.input.includes(modality));
  const output = (modality: Modality) => Number(model.modalities.output.includes(modality));
  const values = {
    contextLog: normalizedLog(context, 2_000_000),
    contextKnown: Number(context > 0),
    outputLimitLog: normalizedLog(outputLimit, 1_000_000),
    outputLimitKnown: Number(outputLimit > 0),
    openWeights: Number(model.openWeights === true),
    openWeightsKnown: Number(typeof model.openWeights === "boolean"),
    inputText: input("text"), inputImage: input("image"), inputAudio: input("audio"), inputPdf: input("pdf"), inputVideo: input("video"),
    outputText: output("text"), outputImage: output("image"), outputAudio: output("audio"), outputPdf: output("pdf"), outputVideo: output("video"),
    tools: Number(facts?.tools === true || supported.has("tools")),
    structuredOutput: Number(facts?.json_schema_outputs === true || supported.has("response_format")),
    reasoning: Number(facts?.reasoning_mode_supported === true || supported.has("reasoning")),
    capabilitiesKnown: Number(knownCapabilities.some((value) => typeof value === "boolean")
      || parameters.some((parameter) => supported.has(parameter))),
  } satisfies Record<(typeof MODEL_FEATURE_NAMES)[number], number>;

  return MODEL_FEATURE_NAMES.map((name) => values[name]);
}
