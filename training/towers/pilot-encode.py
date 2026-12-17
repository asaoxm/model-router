"""Offline E5 embeddings for the RouterLM pilot."""

import argparse
import hashlib
import json
from pathlib import Path
import sys

import numpy as np
import onnxruntime as ort
from tokenizers import Tokenizer


MODEL_SHA256 = "dd476dd0c2514e9b9be83aeb3853fac0763e0bdf4a71645407587d77c48a2d88"
TOKENIZER_SHA256 = "0b44a9d7b51c3c62626640cda0e2c2f70fdacdc25bbbd68038369d14ebdf4c39"
EMBEDDING_WIDTH = 384
MAX_TOKENS = 512
BATCH_SIZE = 8


def verified_file(directory, filename, expected_digest):
    path = directory / filename
    with path.open("rb") as file:
        digest = hashlib.file_digest(file, "sha256").hexdigest()
    if digest != expected_digest:
        raise ValueError(f"E5 artifact digest differs from the pinned revision: {filename}")
    return path


def read_prompts(file):
    prompts = json.load(file)
    if not isinstance(prompts, list) or not prompts:
        raise ValueError("Expected a nonempty array of prompt records.")
    ids = set()
    for row in prompts:
        if not isinstance(row, dict) or not isinstance(row.get("id"), str) \
                or not row["id"] or row["id"] in ids \
                or not isinstance(row.get("text"), str) or not row["text"].strip():
            raise ValueError("Prompt records need nonempty text and unique IDs.")
        ids.add(row["id"])
    return prompts


def encode(prompts, directory):
    model_path = verified_file(directory, "model.onnx", MODEL_SHA256)
    tokenizer_path = verified_file(directory, "tokenizer.json", TOKENIZER_SHA256)
    tokenizer = Tokenizer.from_file(str(tokenizer_path))
    pad_id = tokenizer.token_to_id("<pad>")
    if pad_id is None:
        raise ValueError("The pinned E5 tokenizer is missing its padding token.")
    tokenizer.enable_truncation(max_length=MAX_TOKENS)
    tokenizer.enable_padding(pad_id=pad_id, pad_token="<pad>")
    options = ort.SessionOptions()
    options.intra_op_num_threads = 2
    options.inter_op_num_threads = 1
    session = ort.InferenceSession(str(model_path), sess_options=options, providers=["CPUExecutionProvider"])
    input_names = {item.name for item in session.get_inputs()}
    if not {"attention_mask", "input_ids"} <= input_names or not input_names <= {
        "attention_mask", "input_ids", "token_type_ids"
    }:
        raise ValueError("Unexpected inputs for the pinned E5 graph.")

    embeddings = {}
    for index in range(0, len(prompts), BATCH_SIZE):
        rows = prompts[index:index + BATCH_SIZE]
        encoded = tokenizer.encode_batch([f"query: {row['text']}" for row in rows])
        attention = np.asarray([row.attention_mask for row in encoded], dtype=np.int64)
        model_inputs = {
            "attention_mask": attention,
            "input_ids": np.asarray([row.ids for row in encoded], dtype=np.int64),
        }
        if "token_type_ids" in input_names:
            model_inputs["token_type_ids"] = np.asarray([row.type_ids for row in encoded], dtype=np.int64)
        hidden, = session.run(["last_hidden_state"], model_inputs)
        if hidden.shape != (*attention.shape, EMBEDDING_WIDTH):
            raise ValueError("Unexpected hidden state shape for the pinned E5 graph.")
        mask = attention.astype(np.float32)[..., None]
        pooled = (hidden * mask).sum(axis=1) / mask.sum(axis=1)
        norms = np.linalg.norm(pooled, axis=1, keepdims=True)
        if not np.isfinite(pooled).all() or not np.isfinite(norms).all() or (norms <= 0).any():
            raise ValueError("The E5 graph returned an invalid embedding.")
        vectors = (pooled / norms).tolist()
        embeddings.update((row["id"], vector) for row, vector in zip(rows, vectors, strict=True))
    return embeddings


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("encoder_dir", type=Path, help="Directory holding the pinned E5 ONNX and tokenizer files")
    args = parser.parse_args()
    prompts = read_prompts(sys.stdin.buffer)
    json.dump(encode(prompts, args.encoder_dir), sys.stdout, allow_nan=False, separators=(",", ":"))
    sys.stdout.write("\n")


if __name__ == "__main__":
    main()
