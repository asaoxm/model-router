/**
 * Builds the folder for publishing our prompt model (docs/publishing.md). Uploads nothing.
 *
 *   npx tsx training/towers/publish-prompt-model.ts /mnt/d/router-data/publish/router-prompt-4b-v1
 *
 * The instructions are written from the app's own code, so the published ones cannot differ from those in use.
 */
import { createHash } from "node:crypto";
import { copyFileSync, createReadStream, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DETAIL_GATE_SYSTEM, FACT_SYSTEM, REWRITE_SYSTEM, detailGateFormat, factFormat, format } from "../../server/adapters/ollama-optimizer";
import { EDITOR_SEED } from "../../server/router/prompt-optimize";

const MODEL = "/mnt/d/router-data/ask-keep-v1/ask-keep-v1-Q4_K_M.gguf", FILE = "router-prompt-4b-v1-Q4_K_M.gguf";
/** From docs/prompt-model.md: the exact file that was tested. */
const SHA256 = "3dc3f478f72f73c75263b5a851bda7848dfc6c824102562d3fecfac7945af357";
const [folder] = process.argv.slice(2);
if (!folder) throw new Error("Usage: publish-prompt-model.ts <folder>");
mkdirSync(folder, { recursive: true });
for (const name of ["README.md", "NOTICE", "Modelfile", "example.py"]) copyFileSync(join("training/publish", name), join(folder, name));
copyFileSync("LICENSE", join(folder, "LICENSE"));
writeFileSync(join(folder, "prompts.json"), `${JSON.stringify({
  seed: EDITOR_SEED,
  missing_detail: { system: DETAIL_GATE_SYSTEM, format: detailGateFormat },
  missing_number: { system: FACT_SYSTEM, format: factFormat },
  rewrite: { system: REWRITE_SYSTEM, format },
}, null, 2)}\n`);
if (!existsSync(join(folder, FILE))) copyFileSync(MODEL, join(folder, FILE));
const hash = createHash("sha256");
for await (const part of createReadStream(join(folder, FILE), { highWaterMark: 8 << 20 })) hash.update(part as Buffer);
const sum = hash.digest("hex");
if (sum !== SHA256) throw new Error(`The model file is not the tested one: ${sum}`);
writeFileSync(join(folder, "SHA256SUMS"), `${sum}  ${FILE}\n`);
console.log(`Ready in ${folder}. The model file is the tested one.`);
