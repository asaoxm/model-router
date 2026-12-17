import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { z } from "zod";
import { loadCatalogIndex } from "../server/catalog/load";
import { modalitySchema } from "../server/catalog/schema";
import { ProfileIndex } from "../server/research/index";
import { inspectMessageContent } from "../server/router/assess";
import { defaultPolicy, loadPolicy } from "../server/router/policy";
import { providerPreferencesSchema } from "../server/router/pipeline";
import type { RouteRequest } from "../server/router/stages";
import { previewCatalog } from "../training/towers/catalog-preview";
import { discoverPreviewOllama, OLLAMA_PREVIEW_PROVIDER_ID, withPreviewOllama } from "../training/towers/preview-ollama-roster";
import { LOCAL_PREVIEW_MODEL, type LocalPlannerResult } from "../training/towers/preview-planner";

const MAX_INPUT_CHARS = 300_000;
const MAX_FILE_BYTES = 12 * 1024 * 1024;
const inputSchema = z.object({
  prompt: z.string().trim().max(MAX_INPUT_CHARS).optional(),
  messages: z.array(z.object({ role: z.enum(["system", "developer", "user", "assistant", "tool"]), content: z.unknown() })).min(1).max(100).optional(),
  inputModalities: z.array(modalitySchema).max(5).optional(),
  response_format: z.object({ type: z.enum(["json_schema", "json_object", "text"]) }).optional(),
  tools: z.array(z.unknown()).max(100).optional(),
  max_tokens: z.number().int().min(1).max(1_000_000).optional(),
  max_completion_tokens: z.number().int().min(1).max(1_000_000).optional(),
  provider: providerPreferencesSchema.optional(),
  temperature: z.number().optional(),
  top_p: z.number().optional(),
  logprobs: z.boolean().optional(),
  top_logprobs: z.number().optional(),
}).refine((request) => Boolean(request.prompt) !== Boolean(request.messages), {
  message: "Supply either prompt or messages.",
});

function normalize(text: string, json: boolean): RouteRequest {
  const raw = json ? JSON.parse(text) as unknown : { prompt: text };
  const input = inputSchema.parse(raw);
  const messages = input.messages ?? [{ role: "user", content: input.prompt }];
  if (!input.inputModalities?.some((modality) => modality !== "text") && messages.some(({ content }) =>
    Array.isArray(content) && content.some((part: unknown) => part && typeof part === "object" && "type" in part &&
      (part.type === "file" || part.type === "input_file") && inspectMessageContent([part]).modalities.length === 0))) {
    throw new Error("Declare an input modality for files whose type cannot be determined.");
  }
  const parts = messages.map(({ role, content }) => ({ role, ...inspectMessageContent(content) }));
  const modalities = [...new Set([...(input.inputModalities ?? []), ...parts.flatMap((part) => part.modalities)])];
  if (!parts.some((part) => part.role === "user" && (part.text.trim() || modalities.some((modality) => modality !== "text")))) {
    throw new Error("Supply a user prompt or a declared attachment type.");
  }
  if (parts.reduce((sum, part) => sum + part.text.length, 0) > MAX_INPUT_CHARS) {
    throw new Error("The textual request exceeds the preview length limit.");
  }
  const maxTokens = input.max_completion_tokens ?? input.max_tokens;
  const requestedParameters = (["temperature", "top_p", "logprobs", "top_logprobs"] as const)
    .filter((name) => input[name] !== undefined);
  return {
    model: "router/smart",
    messages: parts.map(({ role, text }) => ({ role, content: text })),
    inputModalities: modalities,
    hasImages: modalities.includes("image"),
    hasTools: Boolean(input.tools?.length),
    hasJsonSchema: input.response_format?.type === "json_schema" || input.response_format?.type === "json_object",
    requestedParameters,
    ...(maxTokens !== undefined ? { max_tokens: maxTokens } : {}),
    ...(input.provider ? { provider: input.provider } : {}),
  };
}

async function readInput(path: string | undefined): Promise<string> {
  if (path && path !== "-") {
    const data = await readFile(path);
    if (data.byteLength > MAX_FILE_BYTES) throw new Error("The input file exceeds the preview size limit.");
    return data.toString("utf8");
  }
  if (process.stdin.isTTY) throw new Error("Pass a prompt, use --file, or pipe a request on stdin.");
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const value of process.stdin) {
    const chunk = Buffer.isBuffer(value) ? value : Buffer.from(value);
    size += chunk.byteLength;
    if (size > MAX_FILE_BYTES) throw new Error("The piped input exceeds the preview size limit.");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size).toString("utf8");
}

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      file: { type: "string" }, json: { type: "boolean" }, "no-llm": { type: "boolean" },
      "no-local": { type: "boolean" }, help: { type: "boolean" },
    },
  });
  if (values.help) {
    console.log('Usage: pnpm routerlm:preview "Prompt text" or pnpm routerlm:preview --json --file request.json [--no-llm | --no-local]');
    return;
  }
  if (positionals.length > 1 || (positionals.length === 1 && values.file)) throw new Error("Pass one prompt or one input file.");
  let request: RouteRequest;
  try {
    request = normalize(positionals[0] ?? await readInput(values.file), values.json ?? false);
  } catch {
    throw new Error("Invalid preview request. Use --help for the input syntax.");
  }
  const configuredPolicy = process.env.ROUTING_CONFIG_PATH;
  const [snapshot, overlay, researchFile, policyFile, discovered] = await Promise.all([
    readFile("catalog/snapshot.json", "utf8"),
    readFile("catalog/research/routing-catalog.json", "utf8"),
    readFile("catalog/research/index.json", "utf8"),
    readFile(configuredPolicy ?? "routing.config.yaml", "utf8").catch((error: NodeJS.ErrnoException) => {
      if (configuredPolicy || error.code !== "ENOENT") throw error;
      return null;
    }),
    values["no-llm"] ? [] : discoverPreviewOllama(),
  ]);
  const installed = values["no-local"] ? [] : discovered;
  const baseCatalog = loadCatalogIndex(snapshot, overlay, process.env.CLOUDFLARE_ACCOUNT_ID);
  const now = Date.now();
  const catalog = withPreviewOllama(baseCatalog, installed, now);
  const localOverlay = catalog !== baseCatalog;
  const configuredProviders = new Set(catalog.listProviders().filter(({ kind, auth }) =>
    kind !== "local" && auth.envVar && Boolean(process.env[auth.envVar]?.trim())).map(({ id }) => id));
  if (localOverlay) configuredProviders.add(OLLAMA_PREVIEW_PROVIDER_ID);
  const context = {
    catalog, configuredProviders, research: ProfileIndex.parse(researchFile), policy: policyFile === null ? defaultPolicy() : loadPolicy(policyFile),
    seed: 1, now,
  };
  const unverifiedPlanner = async (): Promise<LocalPlannerResult> => ({
    source: "unavailable", model: LOCAL_PREVIEW_MODEL, reason: "The pinned local Qwen build was not found in the Ollama inventory.",
  });
  const plannerVerified = discovered.some(({ tag }) => tag === LOCAL_PREVIEW_MODEL);
  const planner = values["no-llm"] ? null : plannerVerified ? undefined : unverifiedPlanner;
  const preview = await previewCatalog(request, context, planner);
  console.log(JSON.stringify({ ...preview, verifiedLocalModels: localOverlay ? installed.length : 0 }, null, 2));
}

await main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "ModelRouter could not build the local preview.");
  process.exitCode = 1;
});
