"""Export the offline two-tower head and compare ONNX Runtime with TypeScript."""

import argparse
import hashlib
import json
from pathlib import Path
import sys

import numpy as np
import onnx
from onnx import TensorProto, helper, numpy_helper
import onnxruntime as ort


INPUTS = ("query", "model", "residual")
OUTPUTS = ("logit", "quality", "task", "difficulty", "format")
ABSOLUTE_TOLERANCE = 2e-6


def export_head(weights, kind):
    """Use fixed weight shapes with a shared symbolic batch dimension."""
    nodes = []
    initializers = []
    latent_width = len(weights["query"]["bias"])

    def affine(name, source, output):
        dense = weights[name]
        kernel_name, bias_name = f"{name}_kernel", f"{name}_bias"
        initializers.extend(
            numpy_helper.from_array(np.asarray(value, dtype=np.float32), tensor_name)
            for value, tensor_name in (
                (dense["kernel"], kernel_name),
                (dense["bias"], bias_name),
            )
        )
        nodes.append(helper.make_node("Gemm", [source, kernel_name, bias_name], [output]))

    # The model residual is centered outside the graph using the training table.
    # Unknown models can use a zero residual with only their metadata features.
    affine("query", "query", "query_affine")
    affine("model", "model", "model_affine")
    initializers.append(numpy_helper.from_array(np.array([1], dtype=np.int64), "latent_axis"))
    nodes.extend([
        helper.make_node("Relu", ["query_affine"], ["query_hidden"]),
        helper.make_node("Relu", ["model_affine"], ["model_hidden"]),
        helper.make_node("Add", ["model_hidden", "residual"], ["model_projected"]),
        helper.make_node("Mul", ["query_hidden", "model_projected"], ["product"]),
        helper.make_node("ReduceSum", ["product", "latent_axis"], ["logit"], keepdims=0),
        helper.make_node("Sigmoid", ["logit"], ["quality"]),
    ])
    for name in OUTPUTS[2:]:
        affine(name, "query_hidden", name)

    def tensor(name, width=None):
        shape = ["batch"] if width is None else ["batch", width]
        return helper.make_tensor_value_info(name, TensorProto.FLOAT, shape)

    graph = helper.make_graph(
        nodes,
        "routerlm_two_tower_smoke" if kind == "synthetic" else "routerlm_two_tower_pilot",
        [
            tensor("query", len(weights["query"]["kernel"])),
            tensor("model", len(weights["model"]["kernel"])),
            tensor("residual", latent_width),
        ],
        [
            tensor("logit"),
            tensor("quality"),
            *(tensor(name, len(weights[name]["bias"])) for name in OUTPUTS[2:]),
        ],
        initializers,
    )
    model = helper.make_model(
        graph,
        producer_name=f"modelrouter-wave4-{kind}",
        ir_version=10,
        opset_imports=[helper.make_operatorsetid("", 17)],
    )
    onnx.checker.check_model(model, full_check=True)
    return model.SerializeToString(deterministic=True)


def check_parity(model, batches):
    session = ort.InferenceSession(model, providers=["CPUExecutionProvider"])
    max_abs_error = 0.0
    batch_sizes = []
    for batch in batches:
        inputs = {name: np.asarray(batch["input"][name], dtype=np.float32) for name in INPUTS}
        results = session.run(list(OUTPUTS), inputs)
        for name, observed in zip(OUTPUTS, results, strict=True):
            expected = np.asarray(batch["expected"][name], dtype=np.float64)
            if observed.shape != expected.shape:
                raise ValueError(f"{name}: shape {observed.shape} did not match {expected.shape}")
            np.testing.assert_allclose(observed, expected, rtol=0, atol=ABSOLUTE_TOLERANCE, equal_nan=False)
            max_abs_error = max(max_abs_error, float(np.max(np.abs(observed - expected))))
        batch_sizes.append(int(inputs["query"].shape[0]))
    if len(set(batch_sizes)) < 2:
        raise ValueError("The smoke test requires at least two distinct batch sizes.")
    return {"batchSizes": batch_sizes, "maxAbsError": max_abs_error}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    parser.add_argument("--kind", choices=("synthetic", "pilot"), default="synthetic")
    options = parser.parse_args()
    fixture = json.load(sys.stdin)
    model = export_head(fixture["weights"], options.kind)
    parity = check_parity(model, fixture["batches"])
    options.output.parent.mkdir(parents=True, exist_ok=True)
    options.output.write_bytes(model)
    print(json.dumps({
        "status": f"{options.kind}-head-parity",
        "opset": 17,
        "provider": "CPUExecutionProvider",
        "sha256": hashlib.sha256(model).hexdigest(),
        "bytes": len(model),
        "absoluteTolerance": ABSOLUTE_TOLERANCE,
        **parity,
    }, sort_keys=True))


if __name__ == "__main__":
    main()
