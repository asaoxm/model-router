import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { freezeLocalStudy, LOCAL_STUDY_DIRECTORY, readLocalStudy } from "../training/towers/local-study-data";
import { PUBLIC_DEVELOPMENT_DIRECTORY, readPublicDevelopment } from "../training/towers/public-development";

const previous = readPublicDevelopment(await readFile(join(PUBLIC_DEVELOPMENT_DIRECTORY, "development.json"), "utf8"));
const path = join(LOCAL_STUDY_DIRECTORY, "dataset.json");
let manifest;
try {
  manifest = readLocalStudy(await readFile(path, "utf8"), previous);
} catch (error) {
  if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  manifest = await freezeLocalStudy(previous);
  await mkdir(LOCAL_STUDY_DIRECTORY, { recursive: true });
  await writeFile(path, JSON.stringify(manifest, null, 2) + "\n", { flag: "wx" });
}
console.log(JSON.stringify({
  datasetSha256: manifest.datasetSha256,
  train: manifest.tasks.filter(({ split }) => split === "train").length,
  heldOut: manifest.tasks.filter(({ split }) => split === "development").length,
  sources: manifest.sources.map(({ dataset, license, splits }) => ({
    dataset, license, splits: splits.map(({ split, sourceRows }) => ({ split, sourceRows })),
  })),
}, null, 2));
