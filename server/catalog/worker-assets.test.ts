import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { indexSnapshot, loadCatalogIndex, mergedSnapshot } from "./load";
import type { CatalogSnapshot } from "./schema";
import { CHECKED_AT_BUILD, checkedAsset } from "./worker-assets";

const ACCOUNT = "0".repeat(32);
const read = (path: string) => readFileSync(path, "utf8");

describe("Worker assets checked at build time", () => {
  it("gives the same catalog as a full load", () => {
    const snapshot = read("catalog/snapshot.json");
    const overlay = read("catalog/research/routing-catalog.json");
    const stored = JSON.stringify({ [CHECKED_AT_BUILD]: true, data: mergedSnapshot(snapshot, overlay) });
    const quick = indexSnapshot(checkedAsset<CatalogSnapshot>(stored)!, ACCOUNT);
    const full = loadCatalogIndex(snapshot, overlay, ACCOUNT);
    const plain = (value: unknown) => JSON.parse(JSON.stringify(value)) as unknown;
    expect(quick.counts).toEqual(full.counts);
    expect(plain(quick.listProviders())).toEqual(plain(full.listProviders()));
    expect(plain(quick.listModels())).toEqual(plain(full.listModels()));
    expect(plain(quick.listModels().map((model) => quick.getEndpoints(model.id))))
      .toEqual(plain(full.listModels().map((model) => full.getEndpoints(model.id))));
  });

  it.each(["not json", "null", "[]", "{}", '{"data":{"models":[]}}', '{"checkedAtBuild":"yes","data":{}}'])("sends %s to the full check", (text) => {
    expect(checkedAsset(text)).toBeNull();
  });
});
