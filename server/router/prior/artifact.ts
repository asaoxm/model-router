import { hashValue } from "../../core/rng";
import { priorArtifactSchema, PRIOR_ARTIFACT_VERSION, type PriorArtifact } from "./types";

export type { PriorArtifact };

/**
 * Artifact write/read with a content hash.
 *
 * The hash covers the payload with `contentHash` removed, canonicalized so key
 * order does not matter. A loader that sees a mismatch must fall back to the
 * rules policy rather than trust weights that no longer match their manifest.
 */

export function buildPriorArtifact(payload: Omit<PriorArtifact, "contentHash">): PriorArtifact {
  const contentHash = hashValue(payload);
  return { ...payload, contentHash } as PriorArtifact;
}

export function serializePriorArtifact(artifact: PriorArtifact): string {
  return `${JSON.stringify(artifact, null, 2)}\n`;
}

export function parsePriorArtifact(text: string): PriorArtifact {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error("Router prior is not valid JSON.");
  }

  const parsed = priorArtifactSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new Error(`Router prior is invalid at ${issue?.path.join(".") || "root"}: ${issue?.message ?? "unknown"}`);
  }

  const { contentHash, ...payload } = parsed.data;
  const expected = hashValue(payload);
  if (contentHash !== expected) {
    throw new Error(
      `Router prior contentHash mismatch (artifact ${contentHash}, computed ${expected}); refusing to use it.`,
    );
  }
  if (parsed.data.version !== PRIOR_ARTIFACT_VERSION) {
    throw new Error(`Router prior version ${parsed.data.version} is not supported.`);
  }
  return parsed.data;
}
