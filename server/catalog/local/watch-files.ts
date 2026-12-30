/** Keeps the collected catalogs in one folder. Node only; imported lazily by the runtime. */
import { appendFile, mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { gunzip, gzip } from "node:zlib";
import { snapshotSchema } from "../schema";
import { parseOpenRouter, type OpenRouterModel } from "../watch/openrouter";
import { emptyState, watchStateSchema, type CatalogSlot, type WatchStore } from "../watch/state";

const pack = promisify(gzip);
const unpack = promisify(gunzip);

export function openWatchFiles(folder: string, log: (line: string) => void): WatchStore {
  const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";
  /** A new file takes the old one's place in one step, so a power cut leaves a whole file. */
  const write = async (name: string, data: string | Uint8Array) => {
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, `${name}.new`), data);
    await rename(join(folder, `${name}.new`), join(folder, name));
  };
  const readPacked = async (name: string): Promise<unknown> => JSON.parse((await unpack(await readFile(join(folder, name)), { maxOutputLength: 100_000_000 })).toString("utf8"));
  const slot = (name: CatalogSlot) => `${name}.json.gz`;
  return {
    async loadState() {
      try {
        return watchStateSchema.parse(JSON.parse(await readFile(join(folder, "state.json"), "utf8")));
      } catch (error) {
        if (!missing(error)) log(`state.json could not be read, starting again: ${(error as Error).message.slice(0, 200)}`);
        return emptyState();
      }
    },
    saveState: (state) => write("state.json", JSON.stringify(state)),
    async loadCatalog(name) {
      try {
        return snapshotSchema.parse(await readPacked(slot(name)));
      } catch (error) {
        if (!missing(error)) log(`${slot(name)} could not be read: ${(error as Error).message.slice(0, 200)}`);
        return null;
      }
    },
    hasCatalog: (name) => stat(join(folder, slot(name))).then(() => true, () => false),
    saveCatalog: async (name, snapshot) => write(slot(name), await pack(JSON.stringify(snapshot))),
    loadOpenRouter: async (): Promise<OpenRouterModel[] | null> => readPacked("openrouter.json.gz").then((data) => parseOpenRouter({ data }), () => null),
    saveOpenRouter: async (models) => write("openrouter.json.gz", await pack(JSON.stringify(models.map(asListed)))),
    async addPredictions(rows) {
      await mkdir(folder, { recursive: true });
      await appendFile(join(folder, "predictions.jsonl"), rows.map((row) => `${JSON.stringify(row)}\n`).join(""));
    },
  };
}

/** Prices are text in OpenRouter's list; ours are numbers. Kept as text, one reader serves both. */
const asListed = (model: OpenRouterModel) => ({ ...model, pricing: Object.fromEntries(Object.entries(model.pricing).map(([key, value]) => [key, String(value)])) });
