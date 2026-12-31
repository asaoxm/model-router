"""Asks one question about a draft prompt, or tidies it. Needs Ollama with router-prompt:4b-v1."""
import json
import os
import pathlib
import sys
import urllib.request

prompts = json.loads((pathlib.Path(__file__).parent / "prompts.json").read_text(encoding="utf-8"))

OLLAMA = os.environ.get("OLLAMA_URL", "http://127.0.0.1:11434")


def ask_model(step: str, draft: str) -> dict:
    body = {
        "model": "router-prompt:4b-v1", "stream": False, "think": False, "format": prompts[step]["format"],
        "options": {"temperature": 0, "seed": prompts["seed"], "num_ctx": 4096, "num_predict": 768},
        "messages": [{"role": "system", "content": prompts[step]["system"]}, {"role": "user", "content": json.dumps({"prompt": draft}, ensure_ascii=False, separators=(",", ":"))}],
    }
    request = urllib.request.Request(OLLAMA + "/api/chat", json.dumps(body).encode(), {"content-type": "application/json"})
    with urllib.request.urlopen(request, timeout=300) as reply:
        return json.loads(json.load(reply)["message"]["content"])


if len(sys.argv) < 2:
    sys.exit('Usage: python example.py "your draft" [maths]')
draft = sys.argv[1]
tidied = ask_model("rewrite", draft)["optimizedPrompt"]
if "maths" in sys.argv[2:]:
    question = ask_model("missing_number", draft)["question"]
else:
    # On a messy draft the model tends to ask needlessly, so check the tidied one.
    reply = ask_model("missing_detail", tidied)
    question = None if reply["answerable"] else reply["clarifyingQuestion"]
print("Question:", question) if question and question != "null" else print("Tidied:", tidied)
