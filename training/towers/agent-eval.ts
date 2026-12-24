/**
 * Scores the shipped Smart router with and without the agent-session estimate on real issues.
 *
 *   npx tsx training/towers/agent-eval.ts dev     while choosing the estimate
 *   npx tsx training/towers/agent-eval.ts test    once, afterwards
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { AGENT_TASK_VALUE_USD } from "../../server/router/value/agent";
import { HARD_CODING, type HardData, type Split } from "./hard-coding-data";
import { cellCost, loadSetups, repoInterval, smartPicks, usualCachedShare } from "./hard-coding-eval";

const split = process.argv[2] as Split;
if (split !== "dev" && split !== "test") throw new Error("Usage: npx tsx training/towers/agent-eval.ts <dev|test>");
const mean = (values: readonly number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
const data = JSON.parse(readFileSync(join(HARD_CODING, "dataset.json"), "utf8")) as HardData;
const all = loadSetups(data);

for (const set of ["python", "multilingual", "longtail"] as const) {
  const setups = all.filter((setup) => setup.set === set);
  const cells = new Map(data.cells.filter((cell) => cell.set === set).map((cell) => [`${cell.taskId}\n${cell.config}`, cell]));
  const trials = data.tasks.filter((task) => task.set === set && task.split === split).map((task) => {
    const row = setups.map((setup) => cells.get(`${task.id}\n${setup.config}`)!);
    return { task, pass: row.map((cell) => mean(cell.passes)), cost: row.map((cell, m) => cellCost(cell, setups[m]!, usualCachedShare(data, set))) };
  });
  const repos = trials.map(({ task }) => task.repo);
  const solved = mean(setups.map((_, m) => mean(trials.map((t) => t.pass[m]!))));
  console.log(`\n=== ${set} ${split}: ${trials.length} issues, ${setups.length} models, ${(100 * solved).toFixed(0)}% solved on average`);
  for (const preset of ["cheapest", "balanced", "quality"] as const) {
    const worth = AGENT_TASK_VALUE_USD[preset];
    const net = (t: (typeof trials)[number], m: number) => 100 * (t.pass[m]! - t.cost[m]! / worth);
    const averages = setups.map((_, m) => mean(trials.map((t) => net(t, m))));
    const base = averages.indexOf(Math.max(...averages));
    console.log(`  ${preset}, a finished task is worth $${worth}`);
    const line = (name: string, picks: readonly number[], expected?: number) => {
      const gap = repoInterval(trials.map((t, i) => net(t, picks[i]!) - net(t, base)), repos);
      const names = [...new Set(picks)].map((m) => [setups[m]!.modelId.split("/")[1]!, picks.filter((pick) => pick === m).length] as const)
        .sort((a, b) => b[1] - a[1]).slice(0, 2).map(([id, n]) => `${id} ${n}`);
      console.log(`    ${name.padEnd(7)} solved ${(100 * mean(trials.map((t, i) => t.pass[picks[i]!]!))).toFixed(1)}%, `
        + `${expected === undefined ? "" : `expected $${expected.toFixed(3)}, `}really $${mean(trials.map((t, i) => t.cost[picks[i]!]!)).toFixed(2)}, `
        + `net ${gap.mean.toFixed(1)} (${gap.low.toFixed(1)} to ${gap.high.toFixed(1)}) [${names.join(", ")}]`);
    };
    line("best", trials.map(() => base));
    for (const agentWork of [false, true]) {
      const picks = smartPicks(setups, trials, preset, agentWork);
      line(agentWork ? "after" : "before", picks.map(({ pick }) => pick), mean(picks.map(({ predictedCost }) => predictedCost)));
    }
  }
}
