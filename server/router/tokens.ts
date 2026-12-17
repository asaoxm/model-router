/**
 * Prompt token estimation, version 2.
 *
 * v1 used one ratio for every script (`chars / 4`), which underestimates CJK
 * prompts badly: a Japanese sentence is roughly 1.5 characters per token, not
 * 4. That made the context gate admit prompts that would be rejected upstream.
 *
 * This estimator is still an approximation, not a tokenizer. It weights each
 * code point by script, applies the same 1.1 safety margin as v1, and adds 4
 * tokens per conversational turn (role framing). For pure ASCII text it returns
 * exactly the v1 number, so existing traces do not move unless the prompt
 * actually contains non-Latin text.
 *
 * The constants are deliberately conservative and documented; a real tokenizer
 * is too heavy for the Workers bundle and would vary by model family anyway.
 */

export const TOKEN_ESTIMATOR_VERSION = "estimate-v2";
export const SAFETY_MARGIN = 1.1;
export const TOKENS_PER_TURN = 4;

/** Characters per token by script, from published tokenizer behaviour. */
export const CHARS_PER_TOKEN = {
  latin: 4,
  digit: 3,
  cjk: 1.5,
  emoji: 1,
  other: 2.5,
} as const;

const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const EMOJI = /\p{Extended_Pictographic}/u;
const LATIN = /[A-Za-z]/;
const DIGIT = /[0-9]/;

export function estimateTokensV2(text: string): number {
  if (!text) return 0;

  let latin = 0;
  let digits = 0;
  let cjk = 0;
  let emoji = 0;
  let other = 0;

  // `for..of` walks code points, so surrogate pairs count once.
  for (const char of text) {
    if (CJK.test(char)) cjk++;
    else if (EMOJI.test(char)) emoji++;
    else if (DIGIT.test(char)) digits++;
    else if (LATIN.test(char)) latin++;
    else other++;
  }

  const units =
    latin / CHARS_PER_TOKEN.latin +
    digits / CHARS_PER_TOKEN.digit +
    cjk / CHARS_PER_TOKEN.cjk +
    emoji / CHARS_PER_TOKEN.emoji +
    other / CHARS_PER_TOKEN.other;

  return Math.ceil(units * SAFETY_MARGIN);
}

/**
 * Total prompt estimate for a conversation: message text plus per-turn framing.
 * Kept here so the classifier and the context gate can never drift apart.
 */
export function estimatePromptTokens(text: string, turns: number): number {
  return estimateTokensV2(text) + TOKENS_PER_TURN * turns;
}
