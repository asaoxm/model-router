/**
 * Deterministic query classifier. It produces features for routing and records
 * them in the decision trace; it never calls a model.
 */

import { estimatePromptTokens, estimateTokensV2, TOKEN_ESTIMATOR_VERSION } from "./tokens";

export type TaskType = "code" | "math" | "reasoning" | "knowledge" | "summarization" | "general";

export interface ClassifierInput {
  messages: readonly { role: string; content: string }[];
  hasTools?: boolean;
  hasJsonSchema?: boolean;
  hasImages?: boolean;
  /** x-router-task override, useful for benchmarks and tests. */
  overrideTaskType?: TaskType;
}

export interface ClassifierFeatures {
  promptTokensEst: number;
  turns: number;
  hasImages: boolean;
  hasTools: boolean;
  hasJsonSchema: boolean;
  codeFenceCount: number;
  mathSymbolRatio: number;
  taskType: TaskType;
  confidence: number;
}

const CODE_PATTERN =
  /\b(function|const|let|class|def|import|return|SELECT|FROM|async|await|npm|git|docker|interface|type)\b|[{}();=><]|```/gi;
const MATH_PATTERN = /[+\-*/=^∑∫√]|\b(prove|theorem|derive|integral|equation|probability|solve|calculate)\b/gi;
const REASON_PATTERN = /\b(why|reason|logic|therefore|because|step by step|explain|infer|deduce)\b/gi;
const SUMMARY_PATTERN = /\b(summarize|summary|tl;?dr|condense|shorten|key points)\b/gi;
const KNOWLEDGE_PATTERN = /\b(what is|who is|who wrote|when did|where is|capital of|how many|define)\b/gi;
const GREETING_PATTERN = /^(hi|hello|hey|thanks|thank you)[.!]?$/i;

/** Per-script estimator (see `tokens.ts`); kept as a named export for callers. */
export function estimateTokens(text: string): number {
  return estimateTokensV2(text);
}

export { TOKEN_ESTIMATOR_VERSION };

export function classify(input: ClassifierInput): ClassifierFeatures {
  const all = input.messages.map((message) => message.content).join("\n");
  const text = all.trim();
  const turns = input.messages.filter((message) => message.role === "user").length;
  const codeFenceCount = (text.match(/```/g)?.length ?? 0) / 2;
  const mathSymbols = text.match(/[+\-*/=^%]/g)?.length ?? 0;
  const mathSymbolRatio = text.length > 0 ? mathSymbols / text.length : 0;

  const scores: Record<Exclude<TaskType, "general">, number> = {
    code: count(CODE_PATTERN, text) + codeFenceCount * 2,
    math: count(MATH_PATTERN, text) + mathSymbolRatio * 40,
    reasoning: count(REASON_PATTERN, text),
    summarization: count(SUMMARY_PATTERN, text),
    knowledge: count(KNOWLEDGE_PATTERN, text),
  };

  let taskType: TaskType = "general";
  let best = 0;
  let second = 0;
  for (const [type, score] of Object.entries(scores) as [Exclude<TaskType, "general">, number][]) {
    if (score > best) {
      second = best;
      best = score;
      taskType = type;
    } else if (score > second) {
      second = score;
    }
  }
  if (best < 1.5 || GREETING_PATTERN.test(text)) {
    taskType = "general";
    best = 0;
    second = 0;
  }

  const confidence = best === 0 ? 0.2 : Math.min(0.95, 0.45 + (best - second) / (best + 2));

  return {
    promptTokensEst: estimatePromptTokens(all, turns),
    turns,
    hasImages: input.hasImages ?? /data:image\/|!\[[^\]]*\]\(/.test(text),
    hasTools: input.hasTools ?? false,
    hasJsonSchema: input.hasJsonSchema ?? false,
    codeFenceCount,
    mathSymbolRatio: Number(mathSymbolRatio.toFixed(4)),
    taskType: input.overrideTaskType ?? taskType,
    confidence: Number(confidence.toFixed(2)),
  };
}

function count(pattern: RegExp, text: string): number {
  return (text.match(pattern)?.length ?? 0);
}
