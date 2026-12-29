"""Joins the trained LoRA with Qwen3.5 4B, ready for conversion to one Ollama model file.

  python prompt-train-merge.py MODEL_DIR ADAPTER_DIR OUT_DIR

The weights are joined in 16 bits on the processor. Making them smaller is a separate step.
"""
import argparse

import torch
from peft import PeftModel
from transformers import AutoModelForCausalLM, AutoTokenizer

parser = argparse.ArgumentParser()
parser.add_argument("model")
parser.add_argument("adapter")
parser.add_argument("out")
args = parser.parse_args()

model = AutoModelForCausalLM.from_pretrained(args.model, dtype=torch.bfloat16, device_map="cpu")
before = {name: weight.float().norm().item() for name, weight in model.named_parameters()}
model = PeftModel.from_pretrained(model, args.adapter)
trained = sum("lora_A" in name for name, _ in model.named_parameters())
model = model.merge_and_unload()
changed = sum(before[name] != weight.float().norm().item() for name, weight in model.named_parameters())
print(f"{trained} trained layers, {changed} weights changed")
# A name mismatch would leave the model untrained without an error.
if not trained or changed < trained * 0.9:
    raise SystemExit("The training result was not applied to every layer.")
model.save_pretrained(args.out)
AutoTokenizer.from_pretrained(args.model).save_pretrained(args.out)
