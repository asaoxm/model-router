/**
 * Fits the agent-session estimate in `server/router/value/agent.ts` on the `dev` tasks only, and
 * compares simple forms of it on groups of runs and makers left out of the fit.
 *
 *   npx tsx training/towers/agent-fit.ts
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { HARD_CODING, type HardData, type SetId } from "./hard-coding-data";
import { loadSetups } from "./hard-coding-eval";

const mean = (values: readonly number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
const SETS: readonly SetId[] = ["python", "multilingual", "longtail"];

export interface AgentRow { set: SetId; modelId: string; maker: string; ability: number; input: number; output: number; cachedShare: number | null; solved: number }

/** Mean tokens and solved share per attempt, one row per model and set, from `dev` tasks. */
export function agentRows(data: HardData): AgentRow[] {
  const dev = new Set(data.tasks.filter((task) => task.split === "dev").map((task) => `${task.set}\n${task.id}`));
  return loadSetups(data).map((setup) => {
    const cells = data.cells.filter((cell) => cell.set === setup.set && cell.config === setup.config && dev.has(`${cell.set}\n${cell.taskId}`));
    const runs = cells.reduce((sum, cell) => sum + cell.passes.length, 0);
    const recorded = cells.filter((cell) => cell.cached > 0);
    const total = (key: "input" | "output" | "cached", from = cells) => from.reduce((sum, cell) => sum + cell[key], 0);
    return {
      set: setup.set, modelId: setup.modelId, maker: setup.modelId.split("/")[0]!, ability: setup.ability,
      input: total("input") / runs, output: total("output") / runs,
      // A few models recorded cached input for only some attempts; those shares are not trusted.
      cachedShare: recorded.length > 0.95 * cells.length ? total("cached", recorded) / total("input", recorded) : null,
      solved: mean(cells.map((cell) => mean(cell.passes))),
    };
  });
}

/** Weighted straight line of y on (ability - 150) / 10. Every set counts the same. */
function line(rows: readonly AgentRow[], y: (row: AgentRow) => number, flat = false): [number, number] {
  const weights = rows.map((row) => 1 / rows.filter((other) => other.set === row.set).length);
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  const average = (values: readonly number[]) => values.reduce((sum, value, i) => sum + value * weights[i]!, 0) / total;
  const x = rows.map((row) => (row.ability - 150) / 10);
  const [mx, my] = [average(x), average(rows.map(y))];
  const slope = flat ? 0 : average(x.map((value, i) => (value - mx) * (y(rows[i]!) - my))) / average(x.map((value) => (value - mx) ** 2));
  return [my - slope * mx, slope];
}

const logit = (p: number) => Math.log(p / (1 - p));
const rmse = (values: readonly number[]) => Math.sqrt(mean(values.map((value) => value ** 2)));

function main(): void {
  const rows = agentRows(JSON.parse(readFileSync(join(HARD_CODING, "dataset.json"), "utf8")) as HardData);
  const targets: Record<string, (row: AgentRow) => number> = {
    "log input": (row) => Math.log(row.input), "log output": (row) => Math.log(row.output), "logit solved": (row) => logit(row.solved),
  };
  const predict = ([a, b]: [number, number], row: AgentRow) => a + b * (row.ability - 150) / 10;
  const makerShift = (train: readonly AgentRow[], fit: [number, number], y: (row: AgentRow) => number, maker: string) => {
    const same = train.filter((row) => row.maker === maker).map((row) => y(row) - predict(fit, row));
    return same.length ? same.reduce((sum, value) => sum + value, 0) / (same.length + 2) : 0;
  };
  console.log("Error on groups left out of the fit (log units)");
  for (const [name, y] of Object.entries(targets)) {
    for (const [group, keys] of [["maker", [...new Set(rows.map((row) => row.maker))]], ["set", SETS]] as const) {
      const errors = (["same for all", "by ability", "by ability and maker"] as const).map((form) => {
        const misses = keys.flatMap((key) => {
          const train = rows.filter((row) => row[group] !== key);
          const fit = line(train, y, form === "same for all");
          return rows.filter((row) => row[group] === key).map((row) => y(row) - predict(fit, row) - (form === "by ability and maker" ? makerShift(train, fit, y, row.maker) : 0));
        });
        return `${form} ${rmse(misses).toFixed(2)}`;
      });
      console.log(`  ${name.padEnd(13)} ${group.padEnd(6)} hidden: ${errors.join(", ")}`);
    }
  }
  console.log("Fit on all dev rows, at ability 150 and per 10 points");
  for (const [name, y] of Object.entries(targets)) {
    for (const flat of [true, false]) {
      const fit = line(rows, y, flat);
      const smear = SETS.map((set) => mean(rows.filter((row) => row.set === set).map((row) => Math.exp(y(row) - predict(fit, row)))));
      console.log(`  ${name} ${flat ? "flat" : "sloped"}: ${fit.map((value) => value.toFixed(3)).join(", ")}${name.startsWith("log ") ? `; typical ${Math.round(Math.exp(fit[0]))}, mean factor ${mean(smear).toFixed(2)}` : ""}`);
    }
  }
  const fresh = SETS.map((set) => mean(rows.flatMap((row) => row.set === set && row.cachedShare !== null ? [Math.log(1 - row.cachedShare)] : [])));
  console.log(`  typical share of input not read from the cache ${Math.exp(mean(fresh)).toFixed(3)} (${fresh.map((share) => Math.exp(share).toFixed(3)).join(", ")})`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
