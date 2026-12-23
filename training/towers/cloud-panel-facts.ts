/**
 * Catalog facts for the panel models: what a router can know before a model has answered anything.
 *
 * Cloud prices (USD per million tokens), release dates and reasoning flags are the models.dev
 * entries in `catalog/research/raw/modelsdev.json`, first-party price where listed. Small open
 * models run locally at no token price. Their sizes come from their names; their release
 * months and reasoning flags were filled in by hand from the public model cards.
 */
export interface PanelFacts {
  maker: string;
  /** Billions of parameters, for models that run locally. */
  localB: number | null;
  reasoning: boolean;
  /** YYYY-MM */
  released: string;
  inputPerMTok: number;
  outputPerMTok: number;
}

/**
 * Epoch Capabilities Index (CC BY 4.0, retrieved 2026-12-22), one published ability number per
 * model. Listed only where the index covers the same release: `glm-4.6`, `gpt-5-chat` and the
 * September `kimi-k2-0905` are not in it.
 */
export const EPOCH_INDEX: Readonly<Record<string, number>> = {
  "claude-sonnet-4": 142.02,
  "deepseek-r1-0528": 140.84,
  "deepseek-v3-0324": 135.39,
  "gemini-2.5-flash": 141.45,
  "gemini-2.5-pro": 144.78,
  "gpt-4.1": 136.28,
  "gpt-5": 150,
  "qwen3-235b-a22b-2507": 138.37,
  "qwen3-235b-a22b-thinking-2507": 143.6,
  "Qwen3-8B": 132.04,
  "gemma-2-9b-it": 111.98,
  "Llama-3.1-8B-Instruct": 110.85,
  "Qwen2.5-Coder-7B-Instruct": 107.16,
};

const local = (maker: string, localB: number, reasoning: boolean, released: string): PanelFacts =>
  ({ maker, localB, reasoning, released, inputPerMTok: 0, outputPerMTok: 0 });
const cloud = (maker: string, reasoning: boolean, released: string, inputPerMTok: number, outputPerMTok: number): PanelFacts =>
  ({ maker, localB: null, reasoning, released, inputPerMTok, outputPerMTok });

/** `maker` is whose training a model builds on, so hiding a maker also hides its derivatives. */
export const PANEL_FACTS: Readonly<Record<string, PanelFacts>> = {
  "DeepHermes-3-Llama-3-8B-Preview": local("meta", 8, false, "2025-02"),
  "DeepSeek-R1-0528-Qwen3-8B": local("qwen", 8, true, "2025-05"),
  "DeepSeek-R1-Distill-Qwen-7B": local("qwen", 7, true, "2025-01"),
  "Fin-R1": local("qwen", 7, true, "2025-03"),
  "GLM-Z1-9B-0414": local("zhipu", 9, true, "2025-04"),
  "Intern-S1-mini": local("intern", 8, true, "2025-08"),
  "Llama-3.1-8B-Instruct": local("meta", 8, false, "2024-07"),
  "Llama-3.1-8B-UltraMedical": local("meta", 8, false, "2024-08"),
  "Llama-3.1-Nemotron-Nano-8B-v1": local("nvidia", 8, true, "2025-03"),
  "MiniCPM4.1-8B": local("openbmb", 8, true, "2025-09"),
  "NVIDIA-Nemotron-Nano-9B-v2": local("nvidia", 9, true, "2025-08"),
  "OpenThinker3-7B": local("qwen", 7, true, "2025-06"),
  "Qwen2.5-Coder-7B-Instruct": local("qwen", 7, false, "2024-09"),
  "Qwen3-8B": local("qwen", 8, true, "2025-04"),
  "cogito-v1-preview-llama-8B": local("meta", 8, false, "2025-04"),
  "gemma-2-9b-it": local("google", 9, false, "2024-06"),
  "glm-4-9b-chat": local("zhipu", 9, false, "2024-06"),
  "granite-3.3-8b-instruct": local("ibm", 8, false, "2025-04"),
  "internlm3-8b-instruct": local("intern", 8, false, "2025-01"),
  "claude-sonnet-4": cloud("anthropic", true, "2025-05", 3, 15),
  "deepseek-r1-0528": cloud("deepseek", true, "2025-05", 0.7, 2.5),
  "deepseek-v3-0324": cloud("deepseek", false, "2025-03", 0.28, 1.14),
  "gemini-2.5-flash": cloud("google", true, "2025-06", 0.3, 2.5),
  "gemini-2.5-pro": cloud("google", true, "2025-06", 1.25, 10),
  "glm-4.6": cloud("zhipu", true, "2025-09", 0.6, 2.2),
  "gpt-4.1": cloud("openai", false, "2025-04", 2, 8),
  "gpt-5": cloud("openai", true, "2025-08", 1.25, 10),
  "gpt-5-chat": cloud("openai", false, "2025-08", 1.25, 10),
  "kimi-k2-0905": cloud("moonshot", false, "2025-09", 0.6, 2.5),
  "qwen3-235b-a22b-2507": cloud("qwen", false, "2025-07", 0.15, 0.8),
  "qwen3-235b-a22b-thinking-2507": cloud("qwen", true, "2025-07", 0.3, 3),
};
