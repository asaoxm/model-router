import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { freezePublicDevelopment, PUBLIC_DEVELOPMENT_DIRECTORY, readPublicDevelopment } from "../training/towers/public-development";

const path = join(PUBLIC_DEVELOPMENT_DIRECTORY, "development.json");
let manifest;
try {
  manifest = readPublicDevelopment(await readFile(path, "utf8"));
} catch (error) {
  if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  manifest = await freezePublicDevelopment();
  await mkdir(PUBLIC_DEVELOPMENT_DIRECTORY, { recursive: true });
  await writeFile(path, JSON.stringify(manifest, null, 2) + "\n", { flag: "wx" });
}
console.log(JSON.stringify({
  developmentPrompts: manifest.tasks.length, datasetSha256: manifest.datasetSha256,
  sources: manifest.sources.map(({ dataset, revision, sourceRows, license }) => ({ dataset, revision, sourceRows, license })),
}, null, 2));
