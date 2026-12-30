"""Fine-tunes Qwen3.5 4B (4-bit LoRA) to ask for a missing fact and to keep every fact in a rewrite.

  python prompt-train.py MODEL_DIR DATA_DIR OUT_DIR [--limit N] [--epochs 1] [--batch 4]

DATA_DIR holds examples.jsonl, systems.json and questions.jsonl, and names.jsonl for --needs. Progress is saved every 200 steps;
running the same command again continues from the last save.
"""
import argparse
import glob
import json
import os
import random
import re

import torch
from peft import LoraConfig, get_peft_model, prepare_model_for_kbit_training
from transformers import AutoModelForCausalLM, AutoTokenizer, BitsAndBytesConfig, Trainer, TrainingArguments

parser = argparse.ArgumentParser()
parser.add_argument("model")
parser.add_argument("data")
parser.add_argument("out")
parser.add_argument("--limit", type=int)
parser.add_argument("--epochs", type=float, default=1)
parser.add_argument("--batch", type=int, default=4)
parser.add_argument("--plan", action="store_true", help="version 2: quote the source of every value before solving")
parser.add_argument("--needs", action="store_true", help="version 3: name every needed value, then quote its source, before solving")
args = parser.parse_args()
random.seed(0)


def read(name):
    return [json.loads(line) for line in open(os.path.join(args.data, name), encoding="utf8")]


systems = json.load(open(os.path.join(args.data, "systems.json"), encoding="utf8"))
if args.plan or args.needs:
    systems["fact"] = systems["factNeeds" if args.needs else "factPlan"]
names = {row["id"].rsplit("/", 1)[0]: row["names"] for row in read("names.jsonl")} if args.needs else {}
questions = {row["id"]: row for row in read("questions.jsonl")}


def needs(row, question):
    """The list of needed values and, for a gap, the name the question asks for. None when a value has no name or an unclear quote."""
    words = lambda text: set(re.findall(r"[a-z]+", text.lower()))
    named = names.get(row["id"].rsplit("/", 1)[0], {})
    if not row["needs"] or any(need["value"] not in named or need.get("unclear") for need in row["needs"]):
        return None
    # The same number can stand in several places; the right one shares the most words with the name.
    fits = lambda name, quote: len({word[:4] for word in words(name) if len(word) > 2} & {word[:4] for word in words(quote)})
    best = lambda name, need: need["quote"] and max([need["quote"], *need.get("others", [])], key=lambda quote: fits(name, quote))
    listed = [(named[need["value"]], best(named[need["value"]], need)) for need in row["needs"]]
    lines = [f"- {name}: " + (f'"{quote}"' if quote else "not stated") for name, quote in listed]
    missing = [name for name, quote in listed if not quote]
    asked = max(missing, key=lambda name: len(words(name) & words(question["question"])) / max(1, len(words(name)))) if missing and question else None
    return "\n".join(["Needed: " + "; ".join(name for name, _ in listed), *lines, "Not all stated." if missing else "All stated."]), asked


def pairs(row):
    """(system, user, answer) for each lesson a row can teach."""
    user = json.dumps({"prompt": row["draft"]}, ensure_ascii=False)
    lessons = []
    question = questions.get(row["id"])
    if args.needs and row["source"] == "maths":
        found = needs(row, question)
        if found and row["omitted"] is None:
            lessons.append(("fact", {"work": f"{found[0]}\n{row['work']}", "unstated": None, "question": None}))
        elif found and question and question["noticeable"]:
            lessons.append(("fact", {"work": found[0], "unstated": found[1], "question": question["question"]}))
    elif args.plan and row["source"] == "maths":
        # A draft whose values could not all be traced teaches nothing reliable about gaps.
        if row["plan"] and row["omitted"] is None:
            lessons.append(("fact", {"work": f"{row['plan']}\n{row['work']}", "unstated": None, "question": None}))
        elif row["plan"] and question and question["noticeable"]:
            lessons.append(("fact", {"work": row["plan"].replace("{gap}", question["unstated"]), "unstated": question["unstated"], "question": question["question"]}))
    elif row["omitted"] is None and row["source"] != "everyday":
        work = row["work"] or "This asks for a program that takes any input, so nothing is missing."
        lessons.append(("fact", {"work": work, "unstated": None, "question": None}))
    elif row["omitted"] and question and question["noticeable"]:
        work = f"{row['work']}\nThe draft does not state this: {question['unstated']}.".strip()
        lessons.append(("fact", {"work": work, "unstated": question["unstated"], "question": question["question"]}))
    if row["omitted"] is None or random.random() < 0.3:
        changes = [] if row["draft"] == row["clean"] else ["Removed small talk and fixed the wording."]
        lessons.append(("rewrite", {"optimizedPrompt": row["clean"], "changes": changes, "clarifyingQuestion": None}))
    return [(systems[kind], user, json.dumps(answer, ensure_ascii=False), kind, bool(answer.get("question"))) for kind, answer in lessons]


tokenizer = AutoTokenizer.from_pretrained(args.model)
END = "<|im_end|>\n"


def encode(system, user, answer, *_):
    start = tokenizer.apply_chat_template([{"role": "system", "content": system}, {"role": "user", "content": user}], tokenize=False, add_generation_prompt=True, enable_thinking=False)
    prompt = tokenizer(start, add_special_tokens=False)["input_ids"]
    reply = tokenizer(answer + END, add_special_tokens=False)["input_ids"]
    # Only the answer is graded.
    return {"input_ids": prompt + reply, "labels": [-100] * len(prompt) + reply}


def collate(batch):
    size = max(len(row["input_ids"]) for row in batch)
    size += -size % 64
    pad = lambda values, fill: torch.tensor([value + [fill] * (size - len(value)) for value in values])
    return {
        "input_ids": pad([row["input_ids"] for row in batch], tokenizer.pad_token_id),
        "labels": pad([row["labels"] for row in batch], -100),
        "attention_mask": pad([[1] * len(row["input_ids"]) for row in batch], 0),
    }


data = {}
for split in ("train", "valid"):
    lessons = [lesson for row in read("examples.jsonl") if row["split"] == split for lesson in pairs(row)]
    random.shuffle(lessons)
    # Rewrites are the easier job and would outnumber the rest, so some are left out.
    asks = [lesson for lesson in lessons if lesson[3] == "fact"]
    lessons = asks + [lesson for lesson in lessons if lesson[3] == "rewrite"][: len(asks) * 2 // 3]
    random.shuffle(lessons)
    lessons = lessons[: args.limit if split == "train" else min(400, args.limit or 400)]
    data[split] = [row for row in (encode(*lesson) for lesson in lessons) if len(row["input_ids"]) <= 1000]
    print(split, len(data[split]), "lessons:", sum(l[3] == "fact" and l[4] for l in lessons), "ask,", sum(l[3] == "fact" and not l[4] for l in lessons), "nothing missing,", sum(l[3] == "rewrite" for l in lessons), "rewrites;", sum(len(r["input_ids"]) for r in data[split]) // max(1, len(data[split])), "tokens on average", flush=True)

model = AutoModelForCausalLM.from_pretrained(
    args.model, device_map="cuda", dtype=torch.bfloat16,
    quantization_config=BitsAndBytesConfig(load_in_4bit=True, bnb_4bit_quant_type="nf4", bnb_4bit_use_double_quant=True, bnb_4bit_compute_dtype=torch.bfloat16))
model.config.use_cache = False
model = prepare_model_for_kbit_training(model, gradient_checkpointing_kwargs={"use_reentrant": False})
model = get_peft_model(model, LoraConfig(r=16, lora_alpha=32, lora_dropout=0.05, target_modules="all-linear", task_type="CAUSAL_LM"))
model.print_trainable_parameters()

class AnswerTrainer(Trainer):
    """Works out word scores for the answer only. Scoring the whole prompt took about 3 GB more."""

    def compute_loss(self, model, inputs, return_outputs=False, num_items_in_batch=None):
        labels = inputs.pop("labels")
        inner = model.get_base_model()
        hidden = inner.model(**inputs, use_cache=False).last_hidden_state[:, :-1]
        graded = labels[:, 1:] != -100
        loss = torch.nn.functional.cross_entropy(inner.lm_head(hidden[graded]).float(), labels[:, 1:][graded], reduction="sum")
        loss = loss / (num_items_in_batch if num_items_in_batch is not None else graded.sum())
        return (loss, {"loss": loss.detach()}) if return_outputs else loss

    def prediction_step(self, model, inputs, prediction_loss_only, ignore_keys=None):
        with torch.no_grad():
            return self.compute_loss(model, self._prepare_inputs(inputs)).detach(), None, None


trainer = AnswerTrainer(
    model=model, train_dataset=data["train"], eval_dataset=data["valid"], data_collator=collate,
    args=TrainingArguments(
        output_dir=args.out, num_train_epochs=args.epochs, per_device_train_batch_size=args.batch, per_device_eval_batch_size=args.batch,
        gradient_accumulation_steps=max(1, 16 // args.batch), learning_rate=1e-4, lr_scheduler_type="cosine", warmup_steps=20, weight_decay=0.0,
        bf16=True, optim="adamw_8bit", logging_steps=10, eval_strategy="steps", eval_steps=200, save_steps=200, save_total_limit=2,
        report_to=[], remove_unused_columns=False, train_sampling_strategy="group_by_length", seed=0))
trainer.train(resume_from_checkpoint=bool(glob.glob(os.path.join(args.out, "checkpoint-*"))))
print(trainer.evaluate())
model.save_pretrained(os.path.join(args.out, "adapter"))
print("peak GPU GB", round(torch.cuda.max_memory_allocated() / 2**30, 1))
