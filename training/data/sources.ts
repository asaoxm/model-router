export const AUTOBENCH = {
  id: "autobench-arb-2026-10",
  repo: "AutoBench/router-benchmark-2026-10",
  revision: "fd62968b8c7ef21206098c19ac4f8d3db867c044",
  url: "https://huggingface.co/datasets/AutoBench/router-benchmark-2026-10#license",
  license: "CC-BY-4.0",
  attribution: "Autobench, Do LLM Routers Pay for Themselves?, 2026",
  use: "external-evaluation",
  sha256: {
    "questions.csv": "c09fff8818218333bb5773e5f96754b41a312c8aa733972cb68f6be024afccb2",
    "matrix.csv": "56d7a5c0a586364c8a0c0d5d737d0a4fde2a311a806b93beee38300e668ba28c",
    "pool.json": "86c83dcbab072a912a1f61f79c76f32d394fad4e2ecccdbc0c80c2a5b40f67a8",
  },
} as const;

export const SOURCE_LEDGER = [
  {
    dataset: AUTOBENCH.id, url: AUTOBENCH.url, revision: AUTOBENCH.revision, license: AUTOBENCH.license,
    attribution: AUTOBENCH.attribution, status: AUTOBENCH.use,
    scope: "Authored questions, published scalar scores, and pool identifiers. Hold out the entire dataset. Exclude raw model outputs, judge analyses and later fill rows.",
  },
  {
    dataset: "builtin-smoke", url: "server/bench/sources/builtin.ts", revision: null, license: "CC0-1.0",
    attribution: "ModelRouter authors", status: "regression",
    scope: "Authored smoke prompts only. Routing selections and answer keys supply zero prompt–model outcomes.",
  },
  {
    dataset: "research-overlay", url: "catalog/research/routing-catalog.json", revision: null,
    license: "MIT models.dev; CC-BY-4.0 Epoch AI; source-specific terms",
    status: "features-only", scope: "Aggregate affinities and independently sourced model features. Exclude from prompt–model outcome counts.",
  },
  {
    dataset: "llm-router-bench", url: "https://github.com/ynulihao/LLMRouterBench/blob/main/LICENSE", revision: null,
    license: "MIT for original contributions",
    status: "held", scope: "Requires source-level rights and approved model/output provenance for each subset.",
  },
  {
    dataset: "martian-routerbench", url: "https://huggingface.co/datasets/withmartian/routerbench", revision: null,
    license: null, status: "held", scope: "Dataset-level permission and upstream rights remain unresolved.",
  },
  {
    dataset: "arena-text-140k", url: "https://huggingface.co/datasets/lmarena-ai/arena-human-preference-140k#license", revision: null,
    license: "CC-BY-4.0 for user prompts",
    status: "held", scope: "Review approved prompt/vote subsets and upstream model terms. Pairwise preference cannot supply an objective oracle matrix.",
  },
  {
    dataset: "routerarena", url: "https://huggingface.co/datasets/RouteWorks/RouterArena", revision: null,
    license: "Apache-2.0 for the associated code", status: "held",
    scope: "Requires source-level rights for questions and scalar outcomes.",
  },
  {
    dataset: "routellm-judged-battles", url: "https://huggingface.co/datasets/routellm/gpt4_judge_battles", revision: null,
    license: "Apache-2.0 publisher tag",
    status: "held", scope: "Review GPT-4 judge provenance and applicable upstream terms.",
  },
] as const;
