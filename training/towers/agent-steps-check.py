"""Do the first steps of a cheap model's run tell whether it will solve the task, and is it worth
handing over to a stronger model? Uses the train split of the agent runs only.

  python3 training/towers/agent-steps-check.py /mnt/d/router-data/agent-steps

Whole projects are left out of each fold. A handover restarts the task: both runs are paid for.
"""

import json
import os
import re
import sys
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path
from statistics import NormalDist

os.environ.setdefault("OPENBLAS_NUM_THREADS", "2")
os.environ.setdefault("OMP_NUM_THREADS", "2")
import numpy as np
from scipy.sparse import csr_matrix, hstack
from sklearn.ensemble import HistGradientBoostingClassifier
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import roc_auc_score
from sklearn.model_selection import GroupKFold
from sklearn.preprocessing import StandardScaler

DATA = Path("training/data/exports/agent-runs/dataset.json")
PAIRS = [
    ("swe-router", "deepseek-v4-flash", "claude-opus-4.7"),
    ("swe-router", "deepseek-v4-flash", "gpt-5.2"),
    ("swe-router", "gpt-5-mini", "claude-opus-4.7"),
    ("swe-router", "gpt-5-mini", "gpt-5.2"),
    ("swe-bench-pro", "luna", "gemini_3_7_flash"),
    ("swe-bench-pro", "terra", "gemini_3_7_flash"),
]
POINTS = [0, 3, 5, 10, "end", "two"]
WORTHS = [1, 5, 20]
# How well a judge of finished runs would have to tell right from wrong.
JUDGES = [0.7, 0.8, 0.9]
EDIT = re.compile(r"sed -i|cat <<|cat >|str_replace|apply_patch|write_text|\.write\(|\btee\b|git apply")
TEST = re.compile(r"pytest|unittest|go test|npm (?:run )?test|jest|mocha|tox")
FIND = re.compile(r"\bgrep\b|\bfind\b|\brg\b|\bls\b")
FILE = re.compile(r"[\w./-]+\.(?:py|go|js|ts|tsx|jsx|rs|java|yml|json|cfg|toml)\b")


def numbers(run, issue, point):
    """Plain measures of the steps so far."""
    steps = run["steps"][:20 if point in ("end", "two") else point]
    commands = [step["command"] for step in steps]
    edits = [bool(EDIT.search(command)) for command in commands]
    files = {name.split("/")[-1] for command in commands for name in FILE.findall(command)}
    named = {name.split("/")[-1] for name in FILE.findall(issue)}
    row = [
        len(issue), len(named), issue.count("```"), "Traceback" in issue,
        sum(step["failed"] for step in steps), sum(edits), edits.index(True) if any(edits) else len(steps) + 1,
        sum(bool(TEST.search(command)) for command in commands), sum(bool(FIND.search(command)) for command in commands),
        len(files), len(files & named), len(commands) - len(set(commands)),
        np.log1p([step["size"] for step in steps]).mean() if steps else 0,
        np.mean([len(step["think"]) for step in steps]) if steps else 0,
        1e3 * sum(run["stepCosts"][:len(steps)]),
    ]
    if point in ("end", "two"):
        patch = run["patch"]
        row += [run["total"], 1e3 * run["cost"], len(patch), patch.count("diff --git"), patch.count("\n+"), patch.count("\n-"),
                bool(re.search(r"diff --git a/\S*test", patch)), patch == "", sum(step["failed"] for step in run["last"])]
    return [float(value) for value in row]


def changed(patch):
    return {line.strip() for line in patch.split("\n") if line[:1] in "+-" and line[:3] not in ("+++", "---") and line[1:].strip()}


def alike(run, twin):
    """How much two attempts at one task changed the same lines and files; -1 without a second attempt."""
    if twin is None:
        return [-1.0, -1.0, 0.0]
    pairs = ((changed(run["patch"]), changed(twin["patch"])), (set(FILE.findall(run["patch"])), set(FILE.findall(twin["patch"]))))
    return [len(a & b) / max(1, len(a | b)) for a, b in pairs] + [abs(run["total"] - twin["total"])]


def words(run, issue, point):
    if point == 0:
        return issue[:4000]
    steps = run["steps"][:20 if point in ("end", "two") else point]
    text = "\n".join(f"{step['think']}\n{step['command']}\n{step['output'][:400]}" for step in steps)
    if point in ("end", "two"):
        text += "\n" + "\n".join(f"{step['think']}\n{step['command']}\n{step['output']}" for step in run["last"]) + "\n" + run["patch"]
    return f"{issue[:3000]}\n{text}"


def learn(plain, texts, target, train, test, weights):
    """The mean of a linear model on words and a small forest on the plain measures."""
    if len(set(target[train])) < 2:
        return np.full(len(test), target[train].mean())
    vector = TfidfVectorizer(max_features=20000, min_df=5, sublinear_tf=True, token_pattern=r"[A-Za-z_]{2,}")
    scale = StandardScaler().fit(plain[train])
    build = lambda rows, matrix: hstack([matrix, csr_matrix(0.1 * scale.transform(plain[rows]))]).tocsr()
    line = LogisticRegression(C=0.5, max_iter=300).fit(build(train, vector.fit_transform([texts[at] for at in train])), target[train], weights[train])
    trees = HistGradientBoostingClassifier(max_iter=80, learning_rate=0.05, max_leaf_nodes=8, min_samples_leaf=30, random_state=1).fit(plain[train], target[train], weights[train])
    return (line.predict_proba(build(test, vector.transform([texts[at] for at in test])))[:, 1] + trees.predict_proba(plain[test])[:, 1]) / 2


def interval(values, projects, weights):
    """Mean over tasks, with a 95% range from resampling whole projects."""
    values = values * weights
    rng = np.random.default_rng(20261224)
    names, at = np.unique(projects, return_inverse=True)
    sums, sizes = np.bincount(at, values), np.bincount(at, weights)
    picks = rng.integers(0, len(names), (2000, len(names)))
    low, high = np.percentile(sums[picks].sum(1) / sizes[picks].sum(1), [2.5, 97.5])
    return f"{values.sum() / weights.sum():5.1f} ({low:.1f} to {high:.1f})"


def judged(wins, strong_win, strong_paid, weights, scored, auc, worth):
    """Handovers by a judge of finished runs whose scores separate right from wrong this well."""
    apart = np.sqrt(2) * NormalDist().inv_cdf(auc)
    score = np.random.default_rng(7).normal(size=len(wins)) + apart * wins
    share = np.average(wins[scored], weights=weights[scored])
    odds = share / (1 - share) * np.exp(apart * score - apart ** 2 / 2)
    right = odds / (1 + odds)
    after = [np.average(strong_win[scored][wins[scored] == won], weights=weights[scored][wins[scored] == won]) for won in (0, 1)]
    return right * after[1] + (1 - right) * after[0] - np.average(strong_paid[scored], weights=weights[scored]) / worth > right


def study(job):
    folder, (source, cheap, strong) = job
    data = json.loads(DATA.read_text())
    tasks = {task["id"]: task for task in data["tasks"] if task["source"] == source and task["split"] == "train"}
    cells = {cell["taskId"]: cell for cell in data["cells"] if cell["source"] == source and cell["config"] == strong and cell["taskId"] in tasks}
    every = [json.loads(line) for line in open(Path(folder) / f"{source}__{cheap}.jsonl")]
    # Success is learned from every run; the handover is scored where the strong model was tried.
    projects = np.array([tasks[run["id"]]["repo"] for run in every])
    wins = np.array([run["pass"] for run in every])
    paid = np.array([run["cost"] for run in every])
    total = np.array([run["total"] for run in every])
    count = {}
    for run in every:
        count[run["id"]] = count.get(run["id"], 0) + 1
    weights = np.array([1 / count[run["id"]] for run in every])
    twins = {}
    for run in every:
        twins.setdefault(run["id"], []).append(run)
    twin = [None if count[run["id"]] == 1 else twins[run["id"]][([other is run for other in twins[run["id"]]].index(True) + 1) % count[run["id"]]] for run in every]
    both = np.array([run["id"] in cells for run in every])
    strong_win = np.array([np.mean(cells[run["id"]]["passes"]) if run["id"] in cells else 0.0 for run in every])
    strong_paid = np.array([cells[run["id"]]["cost"] or 0.0 if run["id"] in cells else 0.0 for run in every])
    scored = np.flatnonzero(both)
    share = lambda values: np.average(values[scored], weights=weights[scored])
    lines = [f"\n=== {source}: {cheap}, then {strong}. {len(every)} runs of {len(count)} tasks; handover scored on {len(set(run['id'] for run in every if run['id'] in cells))} tasks in {len(set(projects[scored]))} projects",
             f"  {cheap} solves {100 * share(wins):.1f}% at ${share(paid):.3f}; {strong} {100 * share(strong_win):.1f}% at ${share(strong_paid):.3f}; either one {100 * share(np.maximum(wins, strong_win)):.1f}%"]
    sums = {}
    for run in every:
        sums[run["id"]] = sums.get(run["id"], 0) + run["pass"]
    again = np.array([(sums[run["id"]] - run["pass"]) / (count[run["id"]] - 1) if count[run["id"]] > 1 else np.nan for run in every])
    lines.append(f"  other attempts by {cheap} at the same task tell the outcome with AUC {roc_auc_score(wins[~np.isnan(again)], again[~np.isnan(again)]):.2f}")
    folds = list(GroupKFold(5).split(every, groups=projects))
    names = {0: "issue text only", 3: "after 3 steps", 5: "after 5 steps", 10: "after 10 steps", "end": "after the cheap run", "two": "after two cheap runs"}
    results = {}
    for point in POINTS:
        # Where a run ends before the point there is nothing left to decide, so its answer stands.
        open_run = np.ones(len(every), bool) if point in (0, "end", "two") else total > point
        plain = np.array([numbers(run, tasks[run["id"]]["text"], point) for run in every])
        if point == "two":
            plain = np.hstack([plain, [alike(run, other) for run, other in zip(every, twin)]])
        texts = [words(run, tasks[run["id"]]["text"], point) for run in every]
        own, other, price = np.zeros(len(every)), np.zeros(len(every)), np.zeros(len(every))
        for train, test in folds:
            use = train[open_run[train]]
            own[test] = learn(plain, texts, wins, use, test, weights)
            tried = use[both[use]]
            other[test] = learn(plain, texts, (strong_win > 0.5).astype(int), tried, test, weights)
            price[test] = strong_paid[tried].mean()
        auc = roc_auc_score(wins[open_run], own[open_run], sample_weight=weights[open_run])
        loss = np.mean((own - wins)[open_run] ** 2) / np.mean((wins[open_run].mean() - wins[open_run]) ** 2)
        fit = np.corrcoef((other - own)[scored], (strong_win - wins)[scored])[0, 1]
        spent = np.zeros(len(every)) if point == 0 else paid if point == "end" else paid + [0 if other is None else other["cost"] for other in twin] if point == "two" else np.array([sum(run["stepCosts"][:point]) for run in every])
        results[point] = (open_run, own, other, price, spent)
        lines.append(f"  {names[point]:21} AUC {auc:.2f}, squared error left {100 * loss:.0f}%, still running {100 * open_run.mean():.0f}%, tells which of the two does better {fit:.2f}")
    for worth in WORTHS:
        net = lambda won, cost: 100 * (won - cost / worth)[scored]
        singles = {cheap: net(wins, paid), strong: net(strong_win, strong_paid)}
        best = max(singles, key=lambda name: np.average(singles[name], weights=weights[scored]))
        rest = next(name for name in singles if name != best)
        lines.append(f"  a solved task is worth ${worth}; points against always {best}")
        lines.append(f"    always {rest:30} {interval(singles[rest] - singles[best], projects[scored], weights[scored])}")
        for point, (open_run, own, other, price, spent) in results.items():
            hand = open_run & (other - price / worth > own)
            won = np.where(hand, strong_win, wins)
            cost = np.where(hand, spent + strong_paid, np.maximum(spent, paid))
            lines.append(f"    {names[point]:37} {interval(net(won, cost) - singles[best], projects[scored], weights[scored])}  hands over {100 * share(hand):.0f}%, solves {100 * share(won):.1f}%, ${share(cost):.3f}")
        sure = wins == 0
        for auc in JUDGES:
            hand = judged(wins, strong_win, strong_paid, weights, scored, auc, worth)
            lines.append(f"    a made-up judge with AUC {auc:.2f}            {interval(net(np.where(hand, strong_win, wins), paid + hand * strong_paid) - singles[best], projects[scored], weights[scored])}  hands over {100 * share(hand):.0f}%")
        lines.append(f"    knowing the cheap run's result         {interval(net(np.where(sure, strong_win, wins), paid + sure * strong_paid) - singles[best], projects[scored], weights[scored])}")
    return "\n".join(lines)


if __name__ == "__main__":
    if len(sys.argv) != 2:
        raise SystemExit(__doc__)
    with ProcessPoolExecutor(6) as pool:
        for text in pool.map(study, [(sys.argv[1], pair) for pair in PAIRS]):
            print(text, flush=True)
