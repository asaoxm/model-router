"""How well does a local model tell right from wrong finished attempts? Reads agent-judge.ts output.

  python3 training/towers/agent-judge-check.py /mnt/d/router-data/agent-steps

Compares it with the simple predictor of agent-steps-check.py on the same attempts, and with both
together. Whole projects are left out of each fold. Ranges are 95% intervals over projects.
"""

import importlib.util
import json
import sys
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

spec = importlib.util.spec_from_file_location("steps", Path(__file__).with_name("agent-steps-check.py"))
steps = importlib.util.module_from_spec(spec)
spec.loader.exec_module(steps)
import numpy as np
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import roc_auc_score
from sklearn.model_selection import GroupKFold

RUNS = [("swe-router", "deepseek-v4-flash"), ("swe-router", "gpt-5-mini"), ("swe-bench-pro", "luna"), ("swe-bench-pro", "terra")]
logit = lambda share: np.log(np.clip(share, 1e-4, 1 - 1e-4) / (1 - np.clip(share, 1e-4, 1 - 1e-4)))


def simple(job):
    """The simple predictor's out-of-project chance for every finished attempt, by task and attempt."""
    folder, (source, config) = job
    tasks = {task["id"]: task for task in json.loads(steps.DATA.read_text())["tasks"] if task["source"] == source and task["split"] == "train"}
    every = [json.loads(line) for line in open(Path(folder) / f"{source}__{config}.jsonl")]
    count, places = {}, []
    for run in every:
        places.append(count.get(run["id"], 0))
        count[run["id"]] = places[-1] + 1
    projects = np.array([tasks[run["id"]]["repo"] for run in every])
    wins = np.array([run["pass"] for run in every])
    weights = np.array([1 / count[run["id"]] for run in every])
    plain = np.array([steps.numbers(run, tasks[run["id"]]["text"], "end") for run in every])
    texts = [steps.words(run, tasks[run["id"]]["text"], "end") for run in every]
    own = np.zeros(len(every))
    for train, test in GroupKFold(5).split(every, groups=projects):
        own[test] = steps.learn(plain, texts, wins, train, test, weights)
    return {(source, config, run["id"], place): (float(chance), project, int(win), len(run["whole"])) for run, place, chance, project, win in zip(every, places, own, projects, wins)}


def within(scores, wins, groups):
    """AUC inside each cheap model, averaged by its number of attempts, so models are never compared."""
    parts = [(roc_auc_score(wins[at], scores[at]), at.sum()) for at in (groups == name for name in np.unique(groups)) if 0 < wins[at].sum() < at.sum()]
    return np.average([auc for auc, _ in parts], weights=[size for _, size in parts])


def ranges(measure, projects, draws=1000):
    rng = np.random.default_rng(20261224)
    rows = [np.flatnonzero(projects == name) for name in np.unique(projects)]
    values = [measure(np.concatenate([rows[at] for at in rng.integers(0, len(rows), len(rows))])) for _ in range(draws)]
    low, high = np.percentile(values, [2.5, 97.5])
    return f"{measure(np.arange(len(projects))):.2f} ({low:.2f} to {high:.2f})"


if __name__ == "__main__":
    if len(sys.argv) != 2:
        raise SystemExit(__doc__)
    # The simple predictor never changes for the same attempts, so its answers are kept. Delete the file to redo them.
    saved = Path(sys.argv[1]) / "simple-predictor.json"
    if not saved.exists():
        with ProcessPoolExecutor(4) as pool:
            saved.write_text(json.dumps([[*key, *value] for part in pool.map(simple, [(sys.argv[1], run) for run in RUNS]) for key, value in part.items()]))
    known = {tuple(row[:4]): row[4:] for row in json.loads(saved.read_text())}
    for path in sorted(Path(sys.argv[1]).glob("judge__mismatch__*.jsonl")):
        read = lambda name: {(row["config"], row["id"]): row["right"] for row in map(json.loads, open(name))}
        wrong, true = read(path), read(str(path).replace("__mismatch__", "__direct__"))
        keys = [key for key in wrong if key in true]
        print(f"control, {len(keys)} changes with their own issue against another task's: AUC {roc_auc_score([1] * len(keys) + [0] * len(keys), [true[key] for key in keys] + [wrong[key] for key in keys]):.2f}, mean chance of yes {np.mean([true[key] for key in keys]):.2f} against {np.mean([wrong[key] for key in keys]):.2f}")
    for path in sorted(path for path in Path(sys.argv[1]).glob("judge__*.jsonl") if "mismatch" not in path.name):
        rows = [json.loads(line) for line in open(path)]
        facts = [known[row["source"], row["config"], row["id"], row["attempt"]] for row in rows]
        assert all(row["pass"] == fact[2] for row, fact in zip(rows, facts)), "The attempts changed since they were judged."
        wins = np.array([row["pass"] for row in rows])
        right = np.array([row["right"] for row in rows])
        own = np.array([fact[0] for fact in facts])
        projects = np.array([fact[1] for fact in facts])
        groups = np.array([row["config"] for row in rows])
        both, inputs = np.zeros(len(rows)), np.column_stack([logit(own), logit(right)] + [groups == name for _, name in RUNS])
        for train, test in GroupKFold(5).split(rows, groups=projects):
            both[test] = LogisticRegression(C=1).fit(inputs[train], wins[train]).predict_proba(inputs[test])[:, 1]
        whole = np.array([fact[3] < 12_000 for fact in facts])
        print(f"\n=== {path.stem}: {len(rows)} attempts, {len(set(projects))} projects, {100 * wins.mean():.0f}% right; it says yes to {100 * (right > 0.5).mean():.0f}% and is correct on {100 * ((right > 0.5) == wins).mean():.0f}%")
        for name, scores in (("local model", right), ("simple predictor", own), ("both together", both)):
            print(f"  {name:17} AUC {ranges(lambda at: within(scores[at], wins[at], groups[at]), projects)}  " + "  ".join(f"{run} {roc_auc_score(wins[groups == run], scores[groups == run]):.2f}" for _, run in RUNS if 0 < wins[groups == run].sum() < (groups == run).sum()))
        print(f"  both minus simple     {ranges(lambda at: within(both[at], wins[at], groups[at]) - within(own[at], wins[at], groups[at]), projects)}")
        print(f"  local model, changes shown whole ({whole.sum()}): AUC {within(right[whole], wins[whole], groups[whole]):.2f}")
