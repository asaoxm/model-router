"""Writes the question a user should be asked for each removed fact, with the untrained Qwen model.

The model sees the removed fact, so this is an easy writing job. First it tries to solve each
incomplete problem three times without knowing that a fact is gone. When all three tries reach the
same number, nobody could tell that something is missing, so asking would be wrong.

  python prompt-train-questions.py MODEL_DIR examples.jsonl questions.jsonl [LIMIT]
"""
import json
import re
import sys
import time
from collections import Counter

from vllm import LLM, SamplingParams

SYSTEM = """The user message is JSON data: a draft problem and one fact its writer forgot to include. Do not solve the problem.
unstated: a short name for the missing value, without the value itself.
question: one short, friendly question that asks the writer for it. Never include the value or hint at it.
Reply with only JSON.
Examples:
{"draft":"Tom buys 3 pens and 2 books. Each pen costs $2. How much does he pay?","forgotten":"A book costs $5."} -> {"unstated":"price of a book","question":"How much does each book cost?"}
{"draft":"Lena is older than her brother. How old will Lena be in 5 years?","forgotten":"Her brother is 9 and Lena is 4 years older."} -> {"unstated":"Lena's age","question":"How old is Lena now?"}"""
SOLVE = """Solve the problem. Work step by step and keep it short. If the problem does not state a value that you need, never assume one: say so instead.
End with one line: "Answer: <number>" or "Answer: cannot tell"."""
NUMBER = re.compile(r"\d+(?:[.,]\d+)*")


def final(text: str) -> str | None:
    """The number a try ends with, or None when it could not tell."""
    line = text.rsplit("Answer:", 1)[1] if "Answer:" in text else ""
    found = NUMBER.findall(line)
    return str(float(found[-1].replace(",", ""))) if found and "cannot" not in line.lower() else None


def repeats_request(question: str, draft: str) -> bool:
    """True when the question only asks for the result the draft wants worked out."""
    words = lambda text: set(re.findall(r"[a-z]+", text.lower())) - {"the", "a", "an", "is", "was", "are", "were", "of", "what", "how", "much", "many", "does", "did", "do", "in", "to"}
    own = words(question)
    asks = [words(part) for part in re.split(r"(?<=[.!?])\s+", draft) if "?" in part]
    return any(len(own & ask) >= 0.7 * len(own | ask) for ask in asks)


def main() -> None:
    model_dir, source, target = sys.argv[1:4]
    limit = int(sys.argv[4]) if len(sys.argv) > 4 else None
    rows = [json.loads(line) for line in open(source, encoding="utf8")]
    rows = [row for row in rows if row["omitted"]][:limit]
    llm = LLM(model_dir, max_model_len=2048, gpu_memory_utilization=0.85, limit_mm_per_prompt={"image": 0, "video": 0}, seed=0)

    def ask(system: str, users: list[str], **options) -> list[list[str]]:
        chats = [[{"role": "system", "content": system}, {"role": "user", "content": user}] for user in users]
        replies = llm.chat(chats, SamplingParams(seed=0, **options), chat_template_kwargs={"enable_thinking": False})
        return [[choice.text for choice in reply.outputs] for reply in replies]

    started, counts = time.time(), Counter()
    tries = ask(SOLVE, [row["clean"] for row in rows], n=3, temperature=0.7, max_tokens=700)
    print(f"solved in {time.time() - started:.0f} s", flush=True)
    texts = ask(SYSTEM, [json.dumps({"draft": row["clean"], "forgotten": row["omitted"]}, ensure_ascii=False) for row in rows], temperature=0, max_tokens=110)
    with open(target, "w", encoding="utf8") as out:
        for row, attempts, (text,) in zip(rows, tries, texts):
            try:
                answer = json.loads(text[text.index("{") : text.rindex("}") + 1])
                unstated, question = answer["unstated"].strip(), answer["question"].strip()
            except (ValueError, KeyError, AttributeError):
                counts["unusable"] += 1
                continue
            stated = set(NUMBER.findall(row["clean"]))
            if not question.endswith("?") or any(value not in stated for value in NUMBER.findall(question + " " + unstated)):
                counts["gave the value away or not a question"] += 1
                continue
            if repeats_request(question, row["clean"]):
                counts["asks for the result itself"] += 1
                continue
            numbers = {final(attempt) for attempt in attempts}
            noticeable = len(numbers) > 1 or None in numbers
            counts["noticeable" if noticeable else "nobody could notice"] += 1
            out.write(json.dumps({"id": row["id"], "noticeable": noticeable, "unstated": unstated, "question": question}, ensure_ascii=False) + "\n")
    print(dict(counts), f"{time.time() - started:.0f} s")


if __name__ == "__main__":
    main()
