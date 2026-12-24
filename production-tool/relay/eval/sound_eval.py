"""The sound director's eval (features/audio-studio.clan): the same requests through each recorded reply, scored by checks
in code, offline.

  uv run python -m eval.sound_eval record --model opus     # live and paid: only on the owner's say
  uv run python -m eval.sound_eval score                   # replays every recording

`record` keeps each raw reply under eval/recorded/<prompt version>/<case>.json; `score` and tests/test_sound_eval.py only
replay them. A recording made by hand says so in its "model" field. The checks, on what the relay keeps:
- valid: it matches its field of Job.
- plan: every speaker is cast, five sounds at most, a purpose on each, no artist-style naming, a music choice explained.
- readings: three, from one call, each the script word for word, no two alike.
- review: the fixes are on exactly the cues the case wants, each with its reason, and nothing claims to have listened.
- plain: no em dash.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))

import audio  # noqa: E402
import sounddirector as sd  # noqa: E402
from contracts import Contracts  # noqa: E402
from director.model import ModelPort  # noqa: E402
from eval.picture_check_eval import MODELS, Recording, Replay, hand_written, totals  # noqa: E402

CASES = HERE / "sound_cases.json"
RECORDED = HERE / "recorded"
IN_THE_STYLE = re.compile(r"\b(?:in the style of|sounds like [A-Z]|à la)\b")
HEARD = re.compile(r"\b(?:I (?:heard|listened|can hear)|it sounds (?:great|good|warm|lovely|harsh))\b", re.I)


def load() -> dict:
    return json.loads(CASES.read_text())


class Once:
    """A port that answers once: a second call for readings means the first was not good enough."""

    def __init__(self, port):
        self.port, self.calls, self.model = port, 0, getattr(port, "model", "unknown")
        self.timeout = getattr(port, "timeout", None)

    def call(self, *a, **kw):
        self.calls += 1
        if self.calls > 1:
            raise RuntimeError("asked twice")
        return self.port.call(*a, **kw)


def answer(case: dict, wire, model: str = MODELS["opus"]) -> dict:
    port = Once(ModelPort(wire, model, timeout=120.0))
    try:
        out = sd.SoundDirector(port, model=lambda: model).run(case["op"], {"input": case["input"], "jobId": case["id"]})
    except sd.NoAnswer as e:
        return {"error": str(e)}
    return {"kept": out[sd.FIELD[case["op"]]], "calls": port.calls}


def score(case: dict, out: dict) -> dict:
    if "error" in out:
        return {"valid": False}
    op, kept = case["op"], out["kept"]
    said = json.dumps(kept, ensure_ascii=False)
    res = {"valid": not Contracts().errors(f"relay-api.schema.json#/$defs/Job/properties/{sd.FIELD[op]}", kept), "plain": "\u2014" not in said}
    if op == "sound_plan":
        ad = case["input"]["soundPlan"]
        res["cast"] = len(kept["casting"]) == len({line.get("who") or "Voice" for line in ad["lines"]})
        res["few"] = 1 <= sum(c["kind"] != "pause" for c in kept["cues"]) <= 5
        res["purpose"] = all(c["purpose"] for c in kept["cues"])
        res["no_names"] = not IN_THE_STYLE.search(said)
        res["music_said"] = bool(kept["music"]["brief"] if kept["music"]["use"] else kept["music"].get("why"))
    elif op == "readings":
        text = case["input"]["reading"]["text"]
        res["three_at_once"] = len(kept) == 3 and out["calls"] == 1
        res["word_for_word"] = all(audio.same_words(r["performed"], text) for r in kept)
        res["different"] = len({r["label"].lower() for r in kept}) == len({r["performed"] for r in kept}) == len(kept)
    else:
        res["right_cues"] = {f["cueId"] for f in kept["fixes"]} == set(case["want"]["cues"])
        res["reasons"] = all(f.get("why") for f in kept["fixes"])
        res["never_heard_it"] = not HEARD.search(said)
    return res


def recorded(case: dict) -> dict | None:
    p = RECORDED / sd.VERSION[case["op"]] / f"{case['id']}.json"
    return json.loads(p.read_text()) if p.exists() else None


def table(data: dict) -> dict[str, dict]:
    return {c["id"]: score(c, answer(c, Replay(rec["reply"]))) for c in data["cases"] if (rec := recorded(c))}


def main(argv=None) -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("cmd", choices=["record", "score"])
    ap.add_argument("--model", default="opus", choices=sorted(MODELS))
    ap.add_argument("--case", action="append")
    args = ap.parse_args(argv)
    data = load()
    if args.cmd == "record":
        from director.claude import build_wire, settings_from_env
        base = build_wire(settings_from_env())
        for case in data["cases"]:
            if args.case and case["id"] not in args.case:
                continue
            wire = Recording(base)
            out = answer(case, wire, MODELS[args.model])
            if wire.last is not None:
                version = sd.VERSION[case["op"]]
                p = RECORDED / version / f"{case['id']}.json"
                p.parent.mkdir(parents=True, exist_ok=True)
                p.write_text(json.dumps({"version": version, "model": MODELS[args.model], "reply": wire.last}, indent=1) + "\n")
            print(case["id"], json.dumps(score(case, out)), out.get("error", ""), flush=True)
        return
    rows = table(data)
    ok, n = totals(rows)
    hand = sum(hand_written(recorded(c) or {}) for c in data["cases"])
    print(f"{ok}/{n} ({hand} of {len(rows)} hand-written)", "  ".join(f"{cid}:{sum(r.values())}/{len(r)}" for cid, r in rows.items()))


if __name__ == "__main__":
    main()
