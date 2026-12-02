import type { Modality } from "../catalog/schema";
import type { ClassifierFeatures } from "./classify";

export interface RequestAssessment {
  task: string;
  complexity: "simple" | "moderate" | "complex";
  modalities: Modality[];
  structuredOutput: boolean;
  research: { recommended: boolean; reason: string };
  planning: { recommended: boolean; reason: string };
  decomposition: { recommended: boolean; reason: string; steps: string[] };
  evidenceCategory: "code" | "math" | "reasoning" | null;
  estimatedOutputTokens: number;
  notes: string[];
}

const SHORT_CHAT = /^(?:hi|hello|hey|hiya|how are you|how's it going|good (?:morning|afternoon|evening)|thanks|thank you)(?:[,.!?\s]+(?:there|how are you|today|doing|doing today|how are you doing|how are you doing today))?[.!?\s]*$/i;
const JSON_REQUEST = /\b(?:return|output|respond (?:in|with)|extract .{0,65} as|format .{0,60} as|produce|generate|give me)\s+(?:only\s+)?(?:a\s+|strict\s+|valid\s+|structured\s+|raw\s+|the\s+)*json\b|\b(?:as|in)\s+(?:valid\s+|strict\s+)?json\b|\b(?:conform to|match|validate against)\b.{0,45}\bjson schema\b/i;
const CURRENT = /\b(latest|up.to.date|today(?:'s)?|right now|current(?:ly)?|in real time|this week|breaking news|live prices?|as of [0-9]|recent (?:news|releases?|changes?|papers?))\b/i;
const RESEARCH = /\b(research|look up|browse|verify|fact.check|check (?:the )?(?:web|sources|docs)|cite|citations?|primary sources|search (?:the )?(?:web|internet))\b/i;
const CODE = /\b(debug|refactor|stack trace|repository|codebase|implement|write (?:a |the )?(?:function|script|code)|compiler|sql query|typescript|python|javascript|unit tests?|api endpoint)\b/i;
const MATH = /\b(calculate|equation|derive|theorem|integral|derivative|algebra|probability|prove|solve for|matrix|matrices)\b/i;
const ANALYSIS = /\b(reason through|trade.?offs?|diagnose|root cause|architect(?:ure)?|analys[ei]s|analy[sz]e|compare|evaluate|deduce|critique|prove|predict|design)\b/i;
const PLAN = /\b(plan|roadmap|design|architect|migrat\w+|implement|investigat\w+|step.by.step|multi.step|rollout|checklist|strategy|workflow|dependencies)\b/i;
const ACTION = /\b(research|analy[sz]e|compare|verify|design|plan|implement|refactor|test|validate|summari[sz]e|extract|recommend|migrat\w+|report)\b/gi;

export function assessRequest(
  messages: readonly { role: string; content: string }[],
  features: ClassifierFeatures,
  input: { modalities?: readonly Modality[]; maxTokens?: number; override?: ClassifierFeatures["taskType"] } = {},
): RequestAssessment {
  const text = ([...messages].reverse().find((message) => message.role === "user")?.content ?? "").trim().slice(0, 30_000);
  const modalities = Array.from(new Set<Modality>(["text", ...(input.modalities ?? []), ...(features.hasImages ? ["image" as const] : [])]));
  const structuredOutput = features.hasJsonSchema || JSON_REQUEST.test(text);
  const greeting = SHORT_CHAT.test(text) && modalities.length === 1 && !structuredOutput && !features.hasTools && features.turns <= 1;
  const sourceRequested = !/\b(?:no|without|don’t|don't|do not)\s+(?:web\s+)?(?:research|browse|search|citations)\b/i.test(text) && RESEARCH.test(text);
  const current = CURRENT.test(text) && !/\bcurrent (?:code|file|branch|attempt|implementation|configuration|project|request)\b/i.test(text);
  const research = !greeting && (current || sourceRequested);
  const actions = new Set((text.match(ACTION) ?? []).map((value) => value.toLowerCase())).size;
  const listed = (text.match(/(?:^|\n)\s*(?:\d+[.)]|[-*])\s+/g) ?? []).length;
  const isCode = input.override === "code" || CODE.test(text) || features.codeFenceCount >= 1;
  const isMath = input.override === "math" || MATH.test(text) || /\d+\s*[+×÷*/-]\s*\d+/.test(text);
  const reasoning = input.override === "reasoning" || ANALYSIS.test(text);
  const summary = /\b(summari[sz]e|summary|tl;?dr|condense|key points)\b/i.test(text);
  const creative = /\b(write|compose|create)\b.{0,40}\b(story|poem|scene|fiction|dialogue)\b/i.test(text);
  const isLong = features.promptTokensEst >= 6_000;
  const hasMedia = modalities.some((modality) => modality !== "text");
  const multiple = actions >= 3 || listed >= 3 || /\b(first.{2,120}\bthen|break (?:it|this) (?:up|down)|divide (?:this|it) into)\b/is.test(text);
  const planning = !greeting && (PLAN.test(text) || multiple || (isLong && reasoning) || (hasMedia && structuredOutput && reasoning));
  const split = !greeting && (multiple || (hasMedia && research) || (isLong && actions >= 2));
  const complex = !greeting && (split || (planning && (reasoning || isCode || isLong)) || (hasMedia && modalities.length >= 3)
    || (isMath && /\b(prove|derive|theorem)\b/i.test(text)) || features.promptTokensEst >= 20_000);
  const complexity = greeting || (!complex && !planning && !research && !hasMedia && !structuredOutput
    && !features.hasTools && !isCode && !isMath && !reasoning && !isLong && text.length < 140)
    ? "simple" : complex ? "complex" : "moderate";

  let task = "General chat";
  let evidenceCategory: RequestAssessment["evidenceCategory"] = null;
  if (greeting) task = "Greeting or small talk";
  else if (modalities.includes("video")) task = "Video understanding";
  else if (modalities.includes("image")) task = "Image understanding";
  else if (modalities.includes("audio")) task = "Audio understanding";
  else if (modalities.includes("pdf")) task = "Document understanding";
  else if (isCode) { task = "Coding"; evidenceCategory = "code"; }
  else if (isMath) { task = "Math"; evidenceCategory = "math"; }
  else if (structuredOutput) task = "Structured output";
  else if (summary) task = "Summarization";
  else if (creative) task = "Creative writing";
  else if (reasoning || planning) { task = "Reasoning and analysis"; evidenceCategory = "reasoning"; }
  else if (research) task = "Research";
  else if (/^(?:what|who|where|when|how many|define)\b/i.test(text)) task = "Knowledge question";

  const steps: string[] = [];
  if (split) {
    if (hasMedia) steps.push("Extract the relevant observations from the inputs.");
    if (research) steps.push("Gather current sources and verify the important facts.");
    if (isCode) steps.push("Separate the implementation into reviewable changes, then test them.");
    if (isMath) steps.push("Work through the derivation and check the result independently.");
    if (structuredOutput) steps.push("Assemble the answer and validate it against the requested JSON structure.");
    else steps.push("Synthesize the results and check them against the request.");
    if (steps.length === 1) steps.unshift("Separate the requested outcomes and handle them in order.");
  }
  const notes = ["Assessment is based on request text and declared input types."];
  if (hasMedia) notes.push("Attachment contents are not analyzed in the routing preview. Media charges depend on the provider and input.");
  if (research) notes.push("A recommendation to research is advisory. This router does not search the web.");
  return {
    task, complexity, modalities, structuredOutput, evidenceCategory,
    estimatedOutputTokens: Math.min(input.maxTokens ?? Number.POSITIVE_INFINITY,
      greeting ? 48 : complexity === "simple" ? 160 : complexity === "moderate" ? 800 : 2_048),
    research: { recommended: research, reason: current && research ? "The prompt depends on current information." : research ? "The prompt asks for sources or verification." : "The prompt contains no clear need for external sources." },
    planning: { recommended: planning, reason: planning ? "The request has steps, dependencies, or constraints to resolve before answering." : "The request can likely be addressed directly." },
    decomposition: { recommended: split, reason: split ? "Separate subtasks would be easier to verify." : "There is no clear benefit to splitting this request.", steps },
    notes,
  };
}

export function inspectMessageContent(content: unknown): { text: string; modalities: Modality[] } {
  if (typeof content === "string") return { text: content, modalities: [] };
  if (!Array.isArray(content)) return { text: "", modalities: [] };
  const text: string[] = [];
  const modalities = new Set<Modality>();
  for (const value of content) {
    if (value === null || typeof value !== "object") continue;
    const part = value as Record<string, unknown>;
    if ((part.type === "text" || part.type === "input_text") && typeof part.text === "string") text.push(part.text);
    if (["image", "image_url", "input_image"].includes(String(part.type))) modalities.add("image");
    if (["video", "video_url", "input_video"].includes(String(part.type))) modalities.add("video");
    if (["audio", "audio_url", "input_audio"].includes(String(part.type))) modalities.add("audio");
    if (part.type === "pdf") modalities.add("pdf");
    if (["file", "input_file"].includes(String(part.type))) {
      const nested = (part.file ?? part.input_file ?? part) as Record<string, unknown>;
      const hint = [nested.mime_type, nested.filename, nested.file_data, nested.file_url]
        .filter((item): item is string => typeof item === "string").map((item) => item.slice(0, 200)).join(" ");
      if (/\bapplication\/pdf\b|\.pdf(?:\W|$)/i.test(hint)) modalities.add("pdf");
      if (/\bvideo\/|\.mp4(?:\W|$)|\.webm(?:\W|$)/i.test(hint)) modalities.add("video");
      if (/\baudio\/|\.wav(?:\W|$)|\.mp3(?:\W|$)/i.test(hint)) modalities.add("audio");
    }
  }
  return { text: text.join("\n"), modalities: [...modalities] };
}
