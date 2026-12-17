import type { Provider } from "../catalog/schema";
import { anthropicAdapter } from "./anthropic";
import { googleAdapter } from "./google";
import { openAiCompatibleAdapter } from "./openai-compatible";
import type { Adapter } from "./types";

export * from "./types";
export { anthropicAdapter } from "./anthropic";
export { googleAdapter } from "./google";
export { openAiCompatibleAdapter } from "./openai-compatible";

/** Local runtimes (Ollama, llama.cpp) expose an OpenAI-compatible server. */
export function pickAdapter(provider: Provider): Adapter {
  switch (provider.kind) {
    case "anthropic":
      return anthropicAdapter;
    case "google-openai":
      return googleAdapter;
    case "openai-compatible":
    case "local":
      return openAiCompatibleAdapter;
  }
}
