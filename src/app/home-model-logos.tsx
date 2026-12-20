import type { CSSProperties } from "react";
import {
  siClaude,
  siCloudflare,
  siDeepseek,
  siGooglegemini,
  siMeta,
  siMistralai,
  siOllama,
  siQwen,
  type SimpleIcon,
} from "simple-icons";
import { CHATGPT_MARK } from "./home-logo-chatgpt";

/**
 * Model families shown on the homepage. Marks come from Simple Icons (CC0
 * path data) and, for ChatGPT, from Wikimedia Commons (public domain). They are
 * drawn unaltered and single-colour. Brand colours are logo data, not UI
 * colour: they tint a mark only while it is in focus, and marks whose brand
 * colour is near black keep the text colour.
 */
export interface ModelLogo {
  id: string;
  name: string;
  maker: string;
  /** SVG path data for the mark, filled with the current colour. */
  path: string;
  viewBox: string;
  /** Brand colour as 6-digit hex, when the source gives one. */
  hex?: string;
}

function fromIcon(id: string, name: string, maker: string, icon: SimpleIcon): ModelLogo {
  return { id, name, maker, path: icon.path, viewBox: "0 0 24 24", hex: icon.hex };
}

export const MODEL_LOGOS: ModelLogo[] = [
  fromIcon("claude", "Claude", "Anthropic", siClaude),
  { id: "chatgpt", name: "ChatGPT", maker: "OpenAI", ...CHATGPT_MARK },
  fromIcon("gemini", "Gemini", "Google", siGooglegemini),
  fromIcon("deepseek", "DeepSeek", "DeepSeek", siDeepseek),
  fromIcon("llama", "Llama", "Meta", siMeta),
  fromIcon("mistral", "Mistral", "Mistral AI", siMistralai),
  fromIcon("qwen", "Qwen", "Alibaba", siQwen),
  fromIcon("workers-ai", "Workers AI", "Cloudflare", siCloudflare),
  fromIcon("ollama", "Ollama", "On your machine", siOllama),
];

const BY_MAKER: Record<string, ModelLogo | undefined> = {
  Anthropic: MODEL_LOGOS[0],
  OpenAI: MODEL_LOGOS[1],
  Google: MODEL_LOGOS[2],
  DeepSeek: MODEL_LOGOS[3],
  Meta: MODEL_LOGOS[4],
};

export function logoForMaker(maker: string): ModelLogo | undefined {
  return BY_MAKER[maker];
}

/** Relative luminance of a 6-digit hex colour, 0..1. */
function luminance(hex: string): number {
  const channel = (i: number) => {
    const c = Number.parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(0) + 0.7152 * channel(2) + 0.0722 * channel(4);
}

/** The colour a mark takes in focus: its brand colour if it reads on a dark page. */
export function brandStyle(logo: ModelLogo): CSSProperties {
  const hex = logo.hex;
  if (!hex || luminance(hex) < 0.08) return {};
  return { "--brand": `#${hex}` } as CSSProperties;
}

export function ModelMark({ logo, className }: { logo: ModelLogo; className?: string }) {
  return (
    <svg viewBox={logo.viewBox} className={className} aria-hidden="true" focusable="false">
      <path d={logo.path} fill="currentColor" />
    </svg>
  );
}
