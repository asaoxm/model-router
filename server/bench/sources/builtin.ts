import { buildSuite } from "../core/factory";
import type { BenchSuite, BenchTask, ScorerSpec, TaskCategory } from "../core/schemas";

/**
 * The built-in smoke suite: 60 author-written tasks across the six categories.
 * Every task has an unambiguous scorer, so it is safe to run unattended.
 * Author-written for this project, released with the repository (CC0-1.0).
 */
export const BUILTIN_SUITE_ID = "builtin-smoke";
export const BUILTIN_LICENSE = "CC0-1.0 (author-written for this project)";

type Draft = { prompt: string; category: TaskCategory; scorer: ScorerSpec; expected?: unknown };
const t = (prompt: string, category: TaskCategory, scorer: ScorerSpec, expected?: unknown): Draft => ({
  prompt,
  category,
  scorer,
  ...(expected === undefined ? {} : { expected }),
});

export const BUILTIN_TASKS: readonly Draft[] = [
  // Math: numeric scorer.
  t("What is 17 + 25? Reply with the number.", "math", { kind: "numeric", tolerance: 0 }, 42),
  t("What is 144 divided by 12? Reply with the number.", "math", { kind: "numeric", tolerance: 0 }, 12),
  t("What is 7 times 8? Reply with the number.", "math", { kind: "numeric", tolerance: 0 }, 56),
  t("What is 3 to the power of 4? Reply with the number.", "math", { kind: "numeric", tolerance: 0 }, 81),
  t("What is 15% of 200?", "math", { kind: "numeric", tolerance: 0 }, 30),
  t("Solve for x: 2x + 6 = 20.", "math", { kind: "numeric", tolerance: 0 }, 7),
  t("What is one half plus one third, as a decimal? Use three decimal places.", "math", { kind: "numeric", tolerance: 0.01 }, 0.833),
  t("A train travels at 60 mph for 2.5 hours. How many miles does it travel?", "math", { kind: "numeric", tolerance: 0 }, 150),
  t("What is 5 factorial?", "math", { kind: "numeric", tolerance: 0 }, 120),
  t("What is the median of 4, 9, 2, 7, 5?", "math", { kind: "numeric", tolerance: 0 }, 5),

  // Knowledge: multiple choice.
  t("What is the capital of Australia?\n(A) Sydney\n(B) Melbourne\n(C) Canberra\n(D) Perth\nAnswer with the letter.", "knowledge", { kind: "choice" }, "C"),
  t("What is the chemical symbol for gold?\n(A) Ag\n(B) Au\n(C) Gd\n(D) Go\nAnswer with the letter.", "knowledge", { kind: "choice" }, "B"),
  t("Which planet is the largest in the Solar System?\n(A) Earth\n(B) Saturn\n(C) Neptune\n(D) Jupiter\nAnswer with the letter.", "knowledge", { kind: "choice" }, "D"),
  t("Who wrote Pride and Prejudice?\n(A) Jane Austen\n(B) Charlotte Bronte\n(C) Mary Shelley\n(D) Virginia Woolf\nAnswer with the letter.", "knowledge", { kind: "choice" }, "A"),
  t("At sea level, water boils at what temperature in Celsius?\n(A) 90\n(B) 95\n(C) 100\n(D) 110\nAnswer with the letter.", "knowledge", { kind: "choice" }, "C"),
  t("Which HTTP status code means Not Found?\n(A) 200\n(B) 301\n(C) 404\n(D) 500\nAnswer with the letter.", "knowledge", { kind: "choice" }, "C"),
  t("Which gas do plants absorb during photosynthesis?\n(A) Oxygen\n(B) Nitrogen\n(C) Carbon dioxide\n(D) Hydrogen\nAnswer with the letter.", "knowledge", { kind: "choice" }, "C"),
  t("TypeScript is built on top of which language?\n(A) Java\n(B) JavaScript\n(C) C++\n(D) Python\nAnswer with the letter.", "knowledge", { kind: "choice" }, "B"),
  t("The Great Barrier Reef lies in which ocean?\n(A) Atlantic\n(B) Indian\n(C) Arctic\n(D) Pacific\nAnswer with the letter.", "knowledge", { kind: "choice" }, "D"),
  t("What is binary 1010 in decimal?\n(A) 8\n(B) 10\n(C) 12\n(D) 14\nAnswer with the letter.", "knowledge", { kind: "choice" }, "B"),

  // Reasoning: multiple choice.
  t("All bloops are razzies. All razzies are lazzies. Which must be true?\n(A) All bloops are lazzies\n(B) All lazzies are bloops\n(C) No lazzies are bloops\n(D) Some bloops are not lazzies\nAnswer with the letter.", "reasoning", { kind: "choice" }, "A"),
  t("What comes next: 2, 6, 12, 20, ?\n(A) 26\n(B) 28\n(C) 30\n(D) 32\nAnswer with the letter.", "reasoning", { kind: "choice" }, "C"),
  t("If it rains, the ground is wet. The ground is not wet. What follows?\n(A) It rained\n(B) It did not rain\n(C) It might have rained\n(D) Nothing follows\nAnswer with the letter.", "reasoning", { kind: "choice" }, "B"),
  t("Which is the odd one out?\n(A) Triangle\n(B) Square\n(C) Circle\n(D) Pentagon\nAnswer with the letter.", "reasoning", { kind: "choice" }, "C"),
  t("Three cats catch three mice in three minutes. How long do 100 cats take to catch 100 mice at the same rate?\n(A) 3 minutes\n(B) 33 minutes\n(C) 100 minutes\n(D) 1 minute\nAnswer with the letter.", "reasoning", { kind: "choice" }, "A"),
  t("A is taller than B, and B is taller than C. Who is tallest?\n(A) A\n(B) B\n(C) C\n(D) Cannot tell\nAnswer with the letter.", "reasoning", { kind: "choice" }, "A"),
  t("What is the angle between the clock hands at 3:15?\n(A) 0 degrees\n(B) 7.5 degrees\n(C) 15 degrees\n(D) 30 degrees\nAnswer with the letter.", "reasoning", { kind: "choice" }, "B"),
  t("Some engineers write tests. Which follows?\n(A) All engineers write tests\n(B) At least one engineer writes tests\n(C) No engineer writes tests\n(D) Tests are written only by engineers\nAnswer with the letter.", "reasoning", { kind: "choice" }, "B"),
  t("A bat and a ball cost $1.10 together. The bat costs $1.00 more than the ball. How much is the ball?\n(A) $0.05\n(B) $0.10\n(C) $0.15\n(D) $1.00\nAnswer with the letter.", "reasoning", { kind: "choice" }, "A"),
  t("If every Zorp is a member of the Blue Club, and some Blue Club members are tall, which must be true?\n(A) Some Zorps are tall\n(B) No Zorp is tall\n(C) Every Zorp is a Blue Club member\n(D) All tall things are Zorps\nAnswer with the letter.", "reasoning", { kind: "choice" }, "C"),

  // Code: exact or numeric output questions.
  t("In Python, what does `print(2**10)` output? Reply with the number only.", "code", { kind: "numeric", tolerance: 0 }, 1024),
  t("In Python, what is `len('hello')`? Reply with the number only.", "code", { kind: "numeric", tolerance: 0 }, 5),
  t("In Python, what does `print(10 // 3)` output? Reply with the number only.", "code", { kind: "numeric", tolerance: 0 }, 3),
  t("In JavaScript, what does `typeof null` return? Reply with the value only.", "code", { kind: "exact" }, "object"),
  t("In Python, what does `print(sorted([3, 1, 2]))` output?", "code", { kind: "contains", value: "[1, 2, 3]", caseSensitive: false }, "[1, 2, 3]"),
  t("In JavaScript, what is the value of `'5' + 5`? Reply with the value only.", "code", { kind: "exact" }, "55"),
  t("In Python, what does `print(bool([]))` output? Reply with True or False.", "code", { kind: "exact" }, "False"),
  t("In Python, what does `print(2 ** 3 ** 2)` output? Reply with the number only.", "code", { kind: "numeric", tolerance: 0 }, 512),
  t("What is the time complexity of binary search on a sorted array of n items? Use big-O notation.", "code", { kind: "contains", value: "log", caseSensitive: false }, "O(log n)"),
  t("In JavaScript, what does `[1,2,3].map(x => x * 2)` return? Reply with the array only.", "code", { kind: "contains", value: "2,4,6", caseSensitive: false }, "[2,4,6]"),

  // Summarization: key facts must survive.
  t("Summarize in one sentence: The router sends short prompts to a small model and only escalates long or tool-using prompts to a large model, which cuts cost while keeping quality.\nInclude the words 'small model'.", "summarization", { kind: "contains", value: "small model", caseSensitive: false }, "small model"),
  t("Summarize in one sentence: Requests are retried at most three times, and every attempt is logged with its latency, cost and the endpoint that served it.\nInclude the word 'three'.", "summarization", { kind: "contains", value: "three", caseSensitive: false }, "three"),
  t("Summarize in one sentence: The catalog is refreshed once a day and a report lists added models, removed models and price changes.\nInclude the word 'daily' or 'day'.", "summarization", { kind: "regex", pattern: "\\b(daily|day)\\b", flags: "i" }, undefined),
  t("Summarize in one sentence: Provider keys are stored as secrets, never returned by the API, and redacted from logs.\nInclude the word 'redacted' or 'secret'.", "summarization", { kind: "regex", pattern: "\\b(redacted|secret)", flags: "i" }, undefined),
  t("Summarize in one sentence: A benchmark run requires a spending limit, stops when the limit is reached, and marks unfinished tasks as skipped.\nInclude the word 'limit'.", "summarization", { kind: "contains", value: "limit", caseSensitive: false }, "limit"),
  t("Summarize in one sentence: Streaming responses are passed through without buffering, so the first token reaches the client as soon as the provider sends it.\nInclude the word 'stream' or 'buffer'.", "summarization", { kind: "regex", pattern: "\\b(stream|buffer)", flags: "i" }, undefined),
  t("Summarize in one sentence: Missing latency statistics rank last, never first, so an unmeasured endpoint cannot win a fastest-provider sort.\nInclude the word 'last'.", "summarization", { kind: "contains", value: "last", caseSensitive: false }, "last"),
  t("Summarize in one sentence: Local models are priced at zero, so routing to them saves money and keeps prompts on the machine.\nInclude the word 'zero' or 'free'.", "summarization", { kind: "regex", pattern: "\\b(zero|free)", flags: "i" }, undefined),
  t("Summarize in one sentence: The AI grader may not grade its own answers unless the user explicitly overrides the guard.\nInclude the word 'grader' or 'judge'.", "summarization", { kind: "regex", pattern: "\\b(grader|judge)", flags: "i" }, undefined),
  t("Summarize in one sentence: Each result carries a confidence interval, and fewer than fifty tasks is reported as a rough check.\nInclude the word 'interval' or 'fifty'.", "summarization", { kind: "regex", pattern: "\\b(interval|fifty|50)\\b", flags: "i" }, undefined),

  // General: exact short answers.
  t("What is the plural of 'analysis'? Reply with one word.", "general", { kind: "exact" }, "analyses"),
  t("What is the chemical formula for water? Reply with the formula only.", "general", { kind: "exact" }, "H2O"),
  t("How many days are in a leap year? Reply with the number only.", "general", { kind: "numeric", tolerance: 0 }, 366),
  t("What is the largest ocean on Earth? Reply with one or two words.", "general", { kind: "exact" }, "Pacific Ocean"),
  t("What does CPU stand for? Reply with the full phrase.", "general", { kind: "exact" }, "central processing unit"),
  t("What is the freezing point of water in Fahrenheit?", "general", { kind: "numeric", tolerance: 0 }, 32),
  t("Which data structure uses first-in, first-out order? Reply with one word.", "general", { kind: "exact" }, "queue"),
  t("What is 100 in Roman numerals? Reply with the numeral only.", "general", { kind: "exact" }, "C"),
  t("How many bits are in one byte? Reply with the number only.", "general", { kind: "numeric", tolerance: 0 }, 8),
  t("What is the SI unit of electric current? Reply with one word.", "general", { kind: "exact" }, "ampere"),
];

export function builtinSuite(now: number): { suite: BenchSuite; tasks: BenchTask[] } {
  return buildSuite({
    id: BUILTIN_SUITE_ID,
    name: "Quick check",
    description: "60 short tasks across math, knowledge, reasoning, code, summarization and general questions.",
    source: "builtin",
    license: BUILTIN_LICENSE,
    attribution: "Written for the Adaptive ModelPilot project.",
    now,
    tasks: BUILTIN_TASKS.map((task) => ({
      messages: [{ role: "user" as const, content: task.prompt }],
      category: task.category,
      scorer: task.scorer,
      ...(task.expected === undefined ? {} : { expected: task.expected }),
    })),
  });
}
