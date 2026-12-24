"""Every Claude job in Napkin OS as a suite for eval/compare.py: one made-up request per task, replayed as the app would
send it, on any model (features/model-compare.clan).

The tasks are files the collector writes (`scripts/compare-models refresh`, eval/collect.py), one per tool, never in the
repo: each line is {tool, job, id, system, user, schema, max_tokens, images, today: {model, effort}}. A task holds its
prompt as it was when collected, so refresh after a prompt changes.
"""

from __future__ import annotations

import gzip
import json
import os
import re
from pathlib import Path

import jsonschema

from director.model import ModelError, Reply, _anthropic_kind, _first_json, schema_in_prompt

TASKS = Path(os.environ.get("COMPARE_TASKS") or Path.home() / "model-compare" / "tasks")
# Jobs the app runs only when its usual way fails (the field-by-field brief): in a full check, not in a quick one.
SPARE = re.compile(r"^(draft_(?!brief_whole)|judge_(?!coherence)|rank_|sharpen_|revise_)")
_FENCE = re.compile(r"\A\s*```(?:json)?\s*\n(.*?)\n?```\s*\Z", re.S)
TIMEOUT_S = 300.0


def tools() -> list[str]:
    return sorted(p.name.removesuffix(".jsonl.gz") for p in TASKS.glob("*.jsonl.gz"))


def load(tool: str) -> list[dict]:
    with gzip.open(TASKS / f"{tool}.jsonl.gz", "rt", encoding="utf-8") as f:
        return [json.loads(line) for line in f if line.strip()]


def spare(case: dict) -> bool:
    return case["tool"] == "brief" and bool(SPARE.match(case["job"]))


class Plain:
    """The wire for a request kept whole: its schema, when it has one, goes in the system prompt, as the app's routes do."""

    def __init__(self, wire):
        self.client, self.api = wire.client, wire.api

    def send(self, *, model, system, turns, schema, max_tokens, effort, timeout, purpose="", **_) -> Reply:
        text = schema_in_prompt(system, schema) if schema else system
        content = [{"type": "document" if i["media_type"] == "application/pdf" else "image", "source": {"type": "base64", **i}}
                   for i in turns[0].get("images") or []] + [{"type": "text", "text": turns[0]["text"]}]
        kw = {"output_config": {"effort": effort}} if effort else {}
        try:
            r = self.client.with_options(timeout=timeout, max_retries=1).messages.create(
                model=model, max_tokens=max_tokens, system=[{"type": "text", "text": text}],
                messages=[{"role": "user", "content": content}], **kw)
        except Exception as e:  # mapped to a kind, as AnthropicWire does
            raise ModelError(f"{purpose}: {type(e).__name__}: {str(e)[:300]}", _anthropic_kind(e)) from e
        u = r.usage
        usage = (u.input_tokens + (u.cache_creation_input_tokens or 0) + (u.cache_read_input_tokens or 0), u.output_tokens)
        said = next((b.text for b in r.content if b.type == "text"), None)
        return Reply(said, {"end_turn": "ok", "max_tokens": "truncated", "refusal": "refusal"}.get(r.stop_reason, "invalid"), usage)


def answer(case: dict, _prompt: str, wire, model: str) -> dict:
    try:
        r = wire.send(model=model, system=case["system"], turns=[{"role": "user", "text": case["user"], "images": case["images"]}],
                      schema=case["schema"], max_tokens=max(case["max_tokens"] or 0, 16_000), effort="medium", timeout=TIMEOUT_S, purpose=case["job"])
    except ModelError as e:
        return {"error": str(e)[:300]}
    return {"stop": r.stop, "text": r.text or ""}


def score(case: dict, out: dict) -> dict:
    """finished: the answer came to its end. json: it is the JSON the app reads. shape: it fits the job's schema."""
    if out.get("stop") != "ok":
        return {"finished": False}
    fenced = _FENCE.match(out["text"])
    try:
        got = _first_json(fenced.group(1) if fenced else out["text"])
    except ValueError:
        return {"finished": True, "json": False}
    res = {"finished": True, "json": isinstance(got, (dict, list))}
    if case["schema"]:
        res["shape"] = not any(True for _ in jsonschema.Draft202012Validator(case["schema"]).iter_errors(got))
    return res
