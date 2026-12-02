import type { Adapter } from "./types";
import { openAiCompatibleAdapter } from "./openai-compatible";

/**
 * Google's OpenAI-compatibility layer (`/v1beta/openai`). Same wire format as
 * any OpenAI-compatible provider; it exists as its own adapter so logs and the
 * decision trace name the real provider family, and so a Google-specific quirk
 * has an obvious home.
 */
export const googleAdapter: Adapter = {
  ...openAiCompatibleAdapter,
  id: "google-openai",
};
