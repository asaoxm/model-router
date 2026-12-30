"""Names every value a maths problem starts from, with the untrained Qwen model, for version 3 lessons.

The model sees the complete problem and where each value is stated, so this is an easy writing job.
One set of names serves both the complete and the incomplete draft of a problem.

  python prompt-train-names.py MODEL_DIR examples.jsonl names.jsonl [LIMIT]
"""
import json
import re
import sys
import time
from collections import Counter

from vllm import LLM, SamplingParams

SYSTEM = """The user message is JSON data: a problem and some values it states, each with the words that state it. Do not solve the problem.
Give each value a short, specific name of 2 to 8 words that says what it measures, as it would be called before anyone knows the value.
Never put a value, a number or words such as half, twice or third in a name. Every name must be different. For a value that compares two things, name the comparison.
Reply with only a JSON list that repeats each value with its words and adds the name, in the same order.
Example:
{"problem":"Tom buys 3 pens for $2 each. Ann sells 10 books. How much does Tom spend, and how many books does Ann sell?","values":[{"value":"3","words":"Tom buys 3 pens"},{"value":"2","words":"for $2 each"},{"value":"10","words":"Ann sells 10 books"}]} -> [{"value":"3","words":"Tom buys 3 pens","name":"number of pens Tom buys"},{"value":"2","words":"for $2 each","name":"price of each pen"},{"value":"10","words":"Ann sells 10 books","name":"number of books Ann sells"}]"""
GIVEN = re.compile(r"\d|\b(?:half|twice|double|triple|thrice|thirds?|fourths?|quarters?|dozens?|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\b", re.I)


def check(text: str, values: list[str]) -> tuple[list[str] | None, str]:
    """The names, or None with the reason they can't be used."""
    try:
        items = json.loads(text[text.index("[") : text.rindex("]") + 1])
        names, repeated = [item["name"].strip().rstrip(".") for item in items], [str(item["value"]) for item in items]
    except (ValueError, AttributeError, KeyError, TypeError):
        return None, "unusable"
    if repeated != values:
        return None, "other values"
    if len({name.lower() for name in names}) != len(values):
        return None, "same name twice"
    if any(GIVEN.search(name) for name in names):
        return None, "gave a value away"
    if any(not name or len(name.split()) > 12 or re.search(r'[;:"\n]', name) for name in names):
        return None, "bad shape"
    return names, "named"


def main() -> None:
    model_dir, source, target = sys.argv[1:4]
    limit = int(sys.argv[4]) if len(sys.argv) > 4 else None
    rows = [json.loads(line) for line in open(source, encoding="utf8")]
    rows = [row for row in rows if row.get("needs") and not row["omitted"]][:limit]
    llm = LLM(model_dir, max_model_len=2048, gpu_memory_utilization=0.85, limit_mm_per_prompt={"image": 0, "video": 0}, seed=0)
    started, counts, left, done = time.time(), Counter(), rows, {}
    # A few names fail the checks; another try with some variety fixes most of them.
    for temperature in (0, 0.7, 0.7, 1.0):
        chats = [[{"role": "system", "content": SYSTEM}, {"role": "user", "content": json.dumps({"problem": row["clean"], "values": [{"value": need["value"], "words": need["quote"]} for need in row["needs"]]}, ensure_ascii=False)}] for row in left]
        replies = llm.chat(chats, SamplingParams(seed=len(done), temperature=temperature, max_tokens=600), chat_template_kwargs={"enable_thinking": False}) if chats else []
        again, counts = [], Counter()
        for row, reply in zip(left, replies):
            names, reason = check(reply.outputs[0].text, [need["value"] for need in row["needs"]])
            counts[reason] += 1
            if names:
                done[row["id"]] = names
            else:
                again.append(row)
        print(f"temperature {temperature}:", dict(counts), flush=True)
        left = again
    with open(target, "w", encoding="utf8") as out:
        for row in rows:
            if row["id"] in done:
                out.write(json.dumps({"id": row["id"], "names": dict(zip((need["value"] for need in row["needs"]), done[row["id"]]))}, ensure_ascii=False) + "\n")
    print(f"named {len(done)} of {len(rows)} problems in {time.time() - started:.0f} s")


if __name__ == "__main__":
    main()
