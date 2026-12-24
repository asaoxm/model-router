"""Does the text of a task tell which model will solve it? Uses the train split only.

  python3 training/towers/agent-runs-check.py embed   (needs a local Ollama with qwen3-embedding:0.6b)
  python3 training/towers/agent-runs-check.py check

Whole projects are left out of each fold. Three predictors are compared for every task and model:
the model's average, plus how hard the text looks, plus which models the text seems to suit.
"""

import json
import os
import sys
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

os.environ.setdefault("OPENBLAS_NUM_THREADS", "6")
os.environ.setdefault("MKL_NUM_THREADS", "6")
import numpy as np  # noqa: E402

FOLDER = Path("training/data/exports/agent-runs")
ORIGIN = os.environ.get("OLLAMA_ORIGIN", "http://127.0.0.1:11435")
MODEL = "qwen3-embedding:0.6b"
WORTHS = (1.0, 5.0)
FOLDS = 5


def embed(texts):
    body = json.dumps({"model": MODEL, "input": texts, "truncate": True, "options": {"num_ctx": 2048}}).encode()
    request = urllib.request.Request(f"{ORIGIN}/api/embed", body, {"content-type": "application/json"})
    with urllib.request.urlopen(request, timeout=300) as response:
        return json.load(response)["embeddings"]


def write_embeddings(data):
    texts = [task["text"][:7000] for task in data["tasks"]]
    batches = [texts[at:at + 16] for at in range(0, len(texts), 16)]
    with ThreadPoolExecutor(4) as pool:
        rows = np.asarray([row for batch in pool.map(embed, batches) for row in batch], dtype=np.float32)
    np.save(FOLDER / "embeddings.npy", rows / np.linalg.norm(rows, axis=1, keepdims=True))
    print(rows.shape)


def solver(kernel, train):
    """Kernel ridge for any penalty from one factorisation."""
    values, vectors = np.linalg.eigh(kernel[np.ix_(train, train)])
    return lambda test, targets, penalty: \
        (kernel[np.ix_(test, train)] @ vectors) @ ((vectors.T @ targets) / (np.maximum(values, 0) + penalty)[:, None])


def folds_of(projects, rng):
    names = sorted(set(projects))
    rng.shuffle(names)
    sizes, fold = np.zeros(FOLDS), {}
    for name in sorted(names, key=lambda name: -projects.count(name)):
        fold[name] = int(np.argmin(sizes))
        sizes[fold[name]] += projects.count(name)
    return np.array([fold[project] for project in projects])


def predict(solve, train, test, solved, penalties):
    """Three nested predictions: average, plus difficulty, plus the model's own fit."""
    hard, fit = penalties
    average = solved[train].mean(0)
    residual = solved[train] - average
    ease = residual.mean(1, keepdims=True)
    base = np.tile(average, (len(test), 1))
    easy = base + solve(test, ease, hard)
    return base, easy, easy + solve(test, residual - ease, fit)


def gain(kernel, solved, fold, grid):
    """Percent of the squared error between models that the text removes, on tasks left out."""
    before = after = 0.0
    for held in range(FOLDS):
        inner = (held + 1) % FOLDS
        fit, tune = np.flatnonzero((fold != held) & (fold != inner)), np.flatnonzero(fold == inner)
        train, test = np.flatnonzero(fold != held), np.flatnonzero(fold == held)
        solve = solver(kernel, fit)
        chosen = grid[int(np.argmin([np.mean((predict(solve, fit, tune, solved, pair)[2] - solved[tune]) ** 2) for pair in grid]))]
        stages = predict(solver(kernel, train), train, test, solved, chosen)
        truth = solved[test] - solved[test].mean(1, keepdims=True)
        errors = [np.sum((stage - stage.mean(1, keepdims=True) - truth) ** 2) for stage in stages]
        before, after = before + errors[1], after + errors[2]
    return 100 * (1 - after / before)


def interval(values, projects, rng):
    groups = {}
    for value, project in zip(values, projects):
        groups.setdefault(project, []).append(value)
    sums = np.array([sum(group) for group in groups.values()])
    sizes = np.array([len(group) for group in groups.values()])
    picks = rng.integers(0, len(sums), (2000, len(sums)))
    low, high = np.percentile(sums[picks].sum(1) / sizes[picks].sum(1), [2.5, 97.5])
    return f"{np.mean(values):.1f} ({low:.1f} to {high:.1f})"


def check(data):
    vectors = np.load(FOLDER / "embeddings.npy")
    row_of = {(task["source"], task["id"]): at for at, task in enumerate(data["tasks"])}
    names = ("model averages", "+ difficulty from text", "+ model fit from text")
    sources = list(dict.fromkeys(task["source"] for task in data["tasks"]))
    # Opus tried only part of the SWE-Router tasks, so those tasks are also compared on their own.
    for source, share in [(source, 0.8) for source in sources] + [("swe-router", 0.0)]:
        rng = np.random.default_rng(20261224)
        tasks = [task for task in data["tasks"] if task["source"] == source and task["split"] == "train"]
        cells = {}
        for cell in data["cells"]:
            if cell["source"] == source:
                cells.setdefault(cell["config"], {})[cell["taskId"]] = cell
        # Only models tried on nearly every task can be compared fairly.
        configs = [config for config, row in cells.items() if sum(task["id"] in row for task in tasks) > share * len(tasks)]
        tasks = [task for task in tasks if all(task["id"] in cells[config] for config in configs)]
        solved = np.array([[np.mean(cells[config][task["id"]]["passes"]) for config in configs] for task in tasks])
        cost = np.array([[cells[config][task["id"]]["cost"] or np.nan for config in configs] for task in tasks])
        priced = ~np.isnan(cost).all(0)
        cost = np.where(np.isnan(cost), np.nanmean(np.where(priced, cost, 0), 0), cost)
        x = vectors[[row_of[(source, task["id"])] for task in tasks]]
        x = x - x.mean(0)
        kernel = x @ x.T
        kernel /= np.trace(kernel) / len(tasks)
        projects = [task["repo"] for task in tasks]
        fold = folds_of(projects, rng)
        predicted = [np.zeros_like(solved) for _ in names]
        usual = np.zeros_like(cost)
        grid = [(a, b) for a in (3.0, 10.0, 30.0, 100.0) for b in (10.0, 30.0, 100.0, 1000.0)]
        for held in range(FOLDS):
            train, test = np.flatnonzero(fold != held), np.flatnonzero(fold == held)
            # The penalties are chosen inside the training folds.
            inner = (held + 1) % FOLDS
            fit, tune = np.flatnonzero((fold != held) & (fold != inner)), np.flatnonzero(fold == inner)
            solve = solver(kernel, fit)
            errors = [[np.mean((stage - solved[tune]) ** 2) for stage in predict(solve, fit, tune, solved, pair)] for pair in grid]
            chosen = grid[int(np.argmin([error[2] for error in errors]))]
            for stage, rows in enumerate(predict(solver(kernel, train), train, test, solved, chosen)):
                predicted[stage][test] = rows
            usual[test] = cost[train].mean(0)
        noise = np.mean([np.var(cells[c][t["id"]]["passes"]) for c in configs for t in tasks])
        print(f"\n{source}{'' if share else ', tasks every model tried'}: {len(tasks)} tasks, {len(set(projects))} projects, {len(configs)} models ({priced.sum()} priced), {100 * solved.mean():.0f}% solved, spread between tries {noise:.3f}")
        for name, rows in zip(names, predicted):
            within = rows - rows.mean(1, keepdims=True)
            truth = solved - solved.mean(1, keepdims=True)
            line = f"  {name:24} squared error {np.mean((rows - solved) ** 2):.4f}, between models {np.mean((within - truth) ** 2):.4f}"
            if priced.sum() > 1:
                for worth in WORTHS:
                    net = 100 * (solved - cost / worth)[:, priced]
                    best = net.mean(0).argmax()
                    pick = (rows - usual / worth)[:, priced].argmax(1)
                    line += f"; ${worth:.0f}: {interval(net[np.arange(len(tasks)), pick] - net[:, best], projects, rng)}"
            print(line)
        # Controls: the same tasks when their project has been seen, and with a real signal added.
        side = np.sign(x @ rng.normal(size=x.shape[1]))[:, None] * np.where(np.arange(len(configs)) % 2, 0.15, -0.15)
        gains = [gain(kernel, truth_of, folds, grid) for truth_of, folds in (
            (solved, fold), (solved, rng.integers(0, FOLDS, len(tasks))), (solved + side, fold))]
        print("  error between models removed by the text: new projects %.1f%%, known projects %.1f%%, planted signal %.1f%%" % tuple(gains))
        oracle = 100 * (solved - cost / 5)[:, priced]
        print(f"  best model for each task, known afterwards, $5: {(oracle.max(1) - oracle[:, oracle.mean(0).argmax()]).mean():.1f} (includes luck)", flush=True)


def main():
    data = json.loads((FOLDER / "dataset.json").read_text())
    if sys.argv[1:] == ["embed"]:
        write_embeddings(data)
    elif sys.argv[1:] == ["check"]:
        check(data)
    else:
        raise SystemExit(__doc__)


main()
