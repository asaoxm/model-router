/**
 * How well are chance and length predicted on short prompts of a kind never trained on?
 *
 *   npx tsx training/towers/value-short.ts
 *
 * Hides one task type at a time from every training source, then predicts the live check's answers.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ANSWER_VALUE_USD, createValueRouter } from "../../server/router/value/rank";
import { chanceOf, readPrompt, valueArtifactSchema, type ValueArtifact } from "../../server/router/value/predict";
import { abilityOf } from "../../server/router/value/ability";
import { PANEL_FOLDER, type PanelData } from "./cloud-panel-data";
import { shortPrompts } from "./short-prompts";
import { fitPrompts, mean, panelOffsets } from "./value-fit";
import { LIVE, OUT, setup, shardFile, smartPicks, type Answer } from "./value-live";

const read = <T>(path: string) => JSON.parse(readFileSync(path, "utf8")) as T;
const shipped = valueArtifactSchema.parse(read("catalog/research/router-value.v1.json"));
const data = read<PanelData>(join(PANEL_FOLDER, "dataset.json"));
const panel = panelOffsets(data);
const { fits, outlooks, typical } = fitPrompts(data, shortPrompts(), panel, shipped.ability);

for (const kind of ["direct", "reasoning"] as const) {
  const { rows, pass, length } = fits[kind];
  const groups = [...new Set(rows.map((row) => `${row.source} ${row.group}`))];
  console.log(`\n${kind}: ${rows.length} prompts, one held out at a time`);
  for (const name of groups) {
    const at = rows.flatMap((row, i) => `${row.source} ${row.group}` === name ? [i] : []);
    console.log(`  ${name.padEnd(22)} ${String(at.length).padStart(4)}  pass ${mean(at.map((i) => rows[i]!.pass)).toFixed(2)} predicted ${mean(at.map((i) => pass.held[i]!)).toFixed(2)}  tokens ${mean(at.map((i) => rows[i]!.tokens)).toFixed(0)}, exp(mean log) ${mean(at.map((i) => Math.exp(rows[i]!.logTokens))).toFixed(0)}, predicted ${mean(at.map((i) => Math.exp(length.held[i]!))).toFixed(0)}`);
  }
}

const { prompts } = read<{ prompts: { id: string; source: string; text: string }[] }>(join(OUT, "frozen.json"));
const local = Array.from({ length: 8 }, (_, at) => {
  type Shard = { model: string; answers: { taskId: string; score: number; tokens: number }[] };
  const folder = "training/data/exports/routerlm-agreement/test";
  const base = read<Shard>(`${folder}/answers-${at}.json`);
  return { model: base.model, reasoning: false, rows: new Map([...base.answers, ...read<Shard>(`${folder}/maths-work/answers-${at}.json`).answers].map((row) => [row.taskId, row])) };
});
const live = LIVE.map((option) => ({ model: option.modelId, reasoning: true, rows: new Map(read<Answer[]>(join(OUT, shardFile(option))).map((row) => [row.taskId, { score: row.score, tokens: row.outputTokens }])) })).filter(({ rows }) => rows.size === prompts.length);
const all = outlooks();
const versions: [string, (source: string) => ValueArtifact][] = [
  ["shipped", () => shipped],
  ["this kind of task hidden", (source) => { const known = hiddenFits.get(source)!; return { ...shipped, ...known }; }],
  ["all short prompts", () => ({ ...shipped, ...all })],
];
const hiddenFits = new Map(["gsm8k", "banking77", "squad"].map((source) => [source, { ...outlooks([source]), typical: typical([source]) }]));
for (const [title, models] of [["live cloud models", live], ["local models", local]] as const) {
  for (const [name, artifactFor] of versions) {
    console.log(`\n${title}, ${name}`);
    for (const source of ["gsm8k", "banking77", "squad"]) {
      const artifact = artifactFor(source);
      const cells = prompts.filter((prompt) => prompt.source === source).flatMap((prompt) => {
        const outlook = readPrompt(prompt.text, artifact);
        return models.map((entry) => ({ real: entry.rows.get(prompt.id)!, tokens: outlook[entry.reasoning ? "reasoning" : "direct"].tokens,
          chance: chanceOf(outlook, abilityOf({ names: [entry.model], reasoning: entry.reasoning }, artifact.ability)!, entry.reasoning, artifact) }));
      });
      const loss = mean(cells.map(({ real, chance }) => -Math.log(real.score ? chance : 1 - chance)));
      console.log(`  ${source.padEnd(10)} right ${(100 * mean(cells.map(({ real }) => real.score))).toFixed(0)}%, predicted ${(100 * mean(cells.map(({ chance }) => chance))).toFixed(0)}%, log loss ${loss.toFixed(2)}; tokens ${mean(cells.map(({ real }) => real.tokens)).toFixed(0)}, predicted ${mean(cells.map(({ tokens }) => tokens)).toFixed(0)}`);
    }
  }
}

// Smart's own picks among the finished cloud models and the local ones, with each prompt's kind of task hidden.
{
  const { catalog, candidates } = setup();
  const finished = new Set(live.map(({ model }) => model));
  const pool = candidates.filter(({ modelId, endpoint }) => endpoint.providerId === "ollama" || finished.has(modelId));
  const answers = new Map(LIVE.filter(({ modelId }) => finished.has(modelId)).map((option) => [`${option.modelId}@${option.providerId}`, new Map(read<Answer[]>(join(OUT, shardFile(option))).map((row) => [row.taskId, row]))]));
  const upstream = new Map(pool.map(({ modelId, endpoint }) => [`${modelId}@${endpoint.providerId}`, endpoint.upstreamModelId]));
  const result = (pick: string, id: string) => {
    const row = answers.get(pick)?.get(id);
    return row ? { score: row.score as number, costUsd: row.costUsd } : { score: local.find(({ model }) => model === upstream.get(pick))!.rows.get(id)!.score, costUsd: 0 };
  };
  console.log("\nSmart's picks, this kind of task hidden");
  const picked = new Map<string, { id: string; pick: string }[]>();
  for (const [source, parts] of hiddenFits) {
    const own = prompts.filter((prompt) => prompt.source === source);
    for (const [preset, picks] of Object.entries(smartPicks(own, catalog, pool, createValueRouter({ ...shipped, ...parts })))) {
      picked.set(preset, [...picked.get(preset) ?? [], ...own.map(({ id }, at) => ({ id, pick: picks[at]! }))]);
    }
  }
  for (const preset of ["cheapest", "balanced", "quality"] as const) {
    const net = ({ id, pick }: { id: string; pick: string }) => { const { score, costUsd } = result(pick, id); return 100 * (score - costUsd / ANSWER_VALUE_USD[preset]); };
    const rows = picked.get(preset)!;
    const best = Math.max(...[...upstream.keys()].map((pick) => mean(rows.map(({ id }) => net({ id, pick })))));
    const counts = new Map<string, number>();
    for (const { pick } of rows) counts.set(pick, (counts.get(pick) ?? 0) + 1);
    console.log(`  ${preset.padEnd(9)} right ${rows.filter(({ id, pick }) => result(pick, id).score).length}, net ${(mean(rows.map(net)) - best).toFixed(1)} against the best single model  [${[...counts].map(([name, n]) => `${name} ${n}`).join(", ")}]`);
  }
}
