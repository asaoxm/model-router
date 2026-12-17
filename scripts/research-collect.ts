/**
 * Fetch the public research sources into `catalog/research/raw/`.
 *
 * Network access and the filesystem live here, never in `server/`. One request
 * per host per second, no logins, no private endpoints, robots-friendly public
 * pages only.
 *
 *   npm run research:collect             # fetch missing sources, reuse cache
 *   npm run research:collect -- --refresh
 *   npm run research:collect -- --offline # fail on a cache miss
 */
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

interface Source {
  id: string;
  title: string;
  url: string;
  file: string;
  license: string;
  usedFor: string[];
  /** `html-extract` pulls the inline JSON leaderboard out of SWE-bench. */
  kind: "json" | "yaml" | "html-extract";
}

export const RESEARCH_SOURCES: Source[] = [
  {
    id: "S1",
    title: "models.dev public model API",
    url: "https://models.dev/api.json",
    file: "modelsdev.json",
    license: "MIT (models.dev)",
    usedFor: ["identity", "limits", "features", "pricing", "offerings"],
    kind: "json",
  },
  {
    id: "S2",
    title: "OpenRouter public model list",
    url: "https://openrouter.ai/api/v1/models",
    file: "openrouter.json",
    license: "Public API; attribution required",
    usedFor: ["pricing cross-check", "supported parameters", "knowledge cutoff", "availability"],
    kind: "json",
  },
  {
    id: "S3",
    title: "Aider polyglot leaderboard",
    url: "https://raw.githubusercontent.com/Aider-AI/aider/main/aider/website/_data/polyglot_leaderboard.yml",
    file: "aider.yml",
    license: "Public leaderboard; metric + link only",
    usedFor: ["code affinity", "tool-use affinity"],
    kind: "yaml",
  },
  {
    id: "S4",
    title: "SWE-bench leaderboard (Verified split)",
    url: "https://www.swebench.com/",
    file: "swebench.json",
    license: "Public leaderboard; metric + link only",
    usedFor: ["code affinity", "agentic tool-use affinity"],
    kind: "html-extract",
  },
];

interface RawMeta {
  id: string;
  url: string;
  file: string;
  status: number;
  bytes: number;
  sha256: string;
  retrievedAt: string;
  license: string;
  title: string;
  usedFor: string[];
  contentType: string | null;
}

const ROOT = resolve(process.cwd(), "catalog/research");
const RAW = resolve(ROOT, "raw");

function parseArgs(argv: string[]) {
  return {
    offline: argv.includes("--offline"),
    refresh: argv.includes("--refresh"),
  };
}

async function sleep(ms: number): Promise<void> {
  await new Promise((done) => setTimeout(done, ms));
}

function extractSwebench(html: string): string {
  const match = /id="leaderboard-data"[^>]*>([\s\S]*?)<\/script>/.exec(html);
  if (!match?.[1]) throw new Error("SWE-bench page no longer embeds `leaderboard-data`; refusing to write an empty source.");
  // Validate it is JSON before caching, so a broken fetch never looks usable.
  JSON.parse(match[1]);
  return match[1];
}

async function fetchOne(source: Source): Promise<{ text: string; contentType: string | null }> {
  const response = await fetch(source.url, {
    headers: {
      Accept: "application/json, text/html, text/yaml, */*",
      "User-Agent": "ModelRouter-Research/0.1 (+https://localhost; public-data-only)",
    },
    redirect: "follow",
  });
  if (!response.ok) throw new Error(`${source.id} returned HTTP ${response.status}`);
  const text = await response.text();
  if (source.kind === "html-extract") return { text: extractSwebench(text), contentType: "application/json" };
  return { text, contentType: response.headers.get("content-type") };
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  await mkdir(RAW, { recursive: true });

  const indexPath = resolve(RAW, "_index.json");
  const existing: RawMeta[] = await readFile(indexPath, "utf8")
    .then((text) => JSON.parse(text) as RawMeta[])
    .catch(() => []);
  const byId = new Map(existing.map((entry) => [entry.id, entry]));
  const failures: string[] = [];
  let lastHost = "";

  for (const source of RESEARCH_SOURCES) {
    const target = resolve(RAW, source.file);
    const meta = byId.get(source.id);
    const cached = await readFile(target, "utf8").catch(() => null);

    if (cached !== null && !args.refresh) {
      console.log(`${source.id} cached (${(cached.length / 1024).toFixed(0)} KB)`);
      if (!meta) {
        byId.set(source.id, {
          id: source.id,
          url: source.url,
          file: source.file,
          status: 200,
          bytes: Buffer.byteLength(cached),
          sha256: createHash("sha256").update(cached).digest("hex"),
          retrievedAt: new Date().toISOString(),
          license: source.license,
          title: source.title,
          usedFor: source.usedFor,
          contentType: null,
        });
      }
      continue;
    }

    if (args.offline) {
      failures.push(`${source.id} has no cached copy`);
      continue;
    }

    const host = new URL(source.url).host;
    if (host === lastHost) await sleep(1_000);
    lastHost = host;

    try {
      const { text, contentType } = await fetchOne(source);
      const bytes = Buffer.byteLength(text);
      if (bytes < 200) throw new Error(`${source.id} returned only ${bytes} bytes`);
      await writeFile(target, text);
      byId.set(source.id, {
        id: source.id,
        url: source.url,
        file: source.file,
        status: 200,
        bytes,
        sha256: createHash("sha256").update(text).digest("hex"),
        retrievedAt: new Date().toISOString(),
        license: source.license,
        title: source.title,
        usedFor: source.usedFor,
        contentType,
      });
      console.log(`${source.id} fetched ${(bytes / 1024).toFixed(0)} KB -> raw/${source.file}`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      failures.push(`${source.id}: ${message}`);
      // Keep a stale cache only if we have one; never write a partial body.
      if (cached === null) console.error(`[research] ${source.id} failed: ${message}`);
    }
  }

  const ordered = RESEARCH_SOURCES.map((source) => byId.get(source.id)).filter((entry): entry is RawMeta => Boolean(entry));
  await writeFile(indexPath, `${JSON.stringify(ordered, null, 2)}\n`);

  if (failures.length > 0) {
    console.error(`[research] ${failures.length} source(s) unavailable:\n- ${failures.join("\n- ")}`);
    process.exit(1);
  }
  console.log(`[research] ${ordered.length} sources cached under catalog/research/raw/`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
