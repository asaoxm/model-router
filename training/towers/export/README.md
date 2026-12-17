# Offline two-tower ONNX smoke test

The smoke test exports the two-tower **head** with fixed synthetic weights and checks its ONNX Runtime CPU outputs against the TypeScript reference at batch sizes one and three. It compares the dot-product logits, sigmoid quality scores, and task, difficulty, and format logits. Query inputs represent the existing encoder output and numeric profile concatenated together. The residual input is centered over the training model table outside the graph, with a zero row for an unseen model. An encoder export and real checkpoint comparison require their own validation.

Run from the repository root in PowerShell with Ubuntu WSL2 and Python 3.12 on Linux x86-64. Download the hash-pinned wheels once, then install and rerun the check offline.

```powershell
wsl -d Ubuntu -- python3 -m pip --isolated --disable-pip-version-check download --index-url https://pypi.org/simple --require-hashes --only-binary=:all: --dest training/data/exports/wave4-wheels -r training/towers/export/requirements-linux-x86_64.txt
wsl -d Ubuntu -- python3 -m pip --isolated --disable-pip-version-check install --no-index --find-links training/data/exports/wave4-wheels --require-hashes --only-binary=:all: --target /tmp/modelrouter-wave4-onnx-971ff762 -r training/towers/export/requirements-linux-x86_64.txt
node --import tsx training/towers/export/fixture.ts | wsl -d Ubuntu -- env PYTHONPATH=/tmp/modelrouter-wave4-onnx-971ff762 python3 -B training/towers/export/smoke.py training/data/exports/wave4-head-smoke.onnx
```

The last command writes the ONNX artifact after the checker and all parity comparisons pass. It prints the SHA‑256, dynamic batch sizes, and maximum absolute error against a tolerance of 0.000002. The artifact and wheel cache stay in the ignored local export directory. The installed tools stay in the temporary WSL2 folder. [ONNX Python API](https://onnx.ai/onnx/intro/python.html) · [ONNX Runtime Python API](https://onnxruntime.ai/docs/get-started/with-python.html)
