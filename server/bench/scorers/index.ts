import type { BenchTask, ScorerSpec } from "../core/schemas";
import type { ScorerResult } from "./normalize";
import { GatewayError } from "../../core/errors";
import { scoreExact, scoreContains, scoreRegex } from "./simple";
import { scoreNumeric } from "./numeric";
import { scoreChoice } from "./choice";
import { scoreJsonSchema } from "./json-schema";
import { fail } from "./normalize";

export type { ScorerResult } from "./normalize";

export interface JudgeScore {
  score: number;
  rationale: string;
  costPico: number;
  judgeModel: string;
}

export interface ScorerDeps {
  /** Effectful: grades free-form output. Supplied by the engine. */
  judge?: (task: BenchTask, output: string) => Promise<JudgeScore>;
  /** Effectful and local-only. Supplied only when code execution is enabled. */
  codeExec?: (task: BenchTask, output: string) => Promise<{ passed: boolean; message: string; score?: number }>;
}

/**
 * Score one output. Deterministic scorers are pure; `judge` and `code-exec`
 * delegate to the injected effects. A scorer error becomes score 0 with the
 * reason in the detail, never a thrown exception that kills a run.
 */
export async function scoreOutput(
  spec: ScorerSpec,
  task: BenchTask,
  output: string,
  deps: ScorerDeps = {},
): Promise<ScorerResult> {
  try {
    switch (spec.kind) {
      case "exact":
        return scoreExact(task.expected, output);
      case "contains":
        return scoreContains(task.expected ?? spec.value, output, spec.caseSensitive ?? false);
      case "regex":
        return scoreRegex(spec.pattern, spec.flags ?? "", output);
      case "numeric":
        return scoreNumeric(task.expected, output, spec.tolerance ?? 0);
      case "choice":
        return scoreChoice(task.expected, output);
      case "json-schema":
        return scoreJsonSchema(spec.schema, output);
      case "judge": {
        if (!deps.judge) return fail("AI grading is not configured for this run.", { scorer: "judge" });
        const judged = await deps.judge(task, output);
        return {
          // 1-5 maps to 0..1 so every scorer shares one scale.
          score: (judged.score - 1) / 4,
          detail: {
            scorer: "judge",
            rubricId: spec.rubricId,
            judgeModel: judged.judgeModel,
            rawScore: judged.score,
            rationale: judged.rationale,
            costPico: judged.costPico,
          },
        };
      }
      case "code-exec": {
        if (!deps.codeExec) {
          return fail("Code execution is unavailable. It runs only in local mode and is off by default.", { scorer: "code-exec" });
        }
        const result = await deps.codeExec(task, output);
        return {
          score: result.score ?? (result.passed ? 1 : 0),
          detail: { scorer: "code-exec", passed: result.passed, message: result.message },
        };
      }
      case "none":
        return { score: 1, detail: { scorer: "none", note: "Not graded; compare outputs, cost and speed only." } };
      default:
        return fail("Unknown scorer.");
    }
  } catch (error) {
    if (error instanceof GatewayError && error.code === "budget_exhausted") throw error;
    return fail(`Scoring failed: ${(error as Error).message}`, { scorer: spec.kind });
  }
}

/** For sync scorers in tests and the UI preview. Throws on effectful scorers. */
export function scoreSync(spec: ScorerSpec, task: BenchTask, output: string): ScorerResult {
  switch (spec.kind) {
    case "exact":
      return scoreExact(task.expected, output);
    case "contains":
      return scoreContains(task.expected ?? spec.value, output, spec.caseSensitive ?? false);
    case "regex":
      return scoreRegex(spec.pattern, spec.flags ?? "", output);
    case "numeric":
      return scoreNumeric(task.expected, output, spec.tolerance ?? 0);
    case "choice":
      return scoreChoice(task.expected, output);
    case "json-schema":
      return scoreJsonSchema(spec.schema, output);
    case "none":
      return { score: 1, detail: { scorer: "none" } };
    default:
      throw new Error(`${spec.kind} scoring is effectful; use scoreOutput.`);
  }
}
