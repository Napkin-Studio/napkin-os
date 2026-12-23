"""Skye's prompt review (features/script-editor.clan): our 20 fixture shots × 6 intents through the
writer, scored by checks in code. A person runs `record` with the eval key before PR 3 merges and
logs the result in the record; CI only replays (`score`), so it makes no model call.

  uv run python -m eval.skye_eval record              # live: Bedrock (or locally under scripts/model-local run)
  uv run python -m eval.skye_eval score               # replays eval/recorded/<PROMPT_VERSION>/*.json
  uv run python -m eval.skye_eval score --passthrough # the checks over the no-model writer

The checks: a draft comes back (or a question, never both); every @name is kept (a draft too), none
invented and none swapped for another (a bare @samurai never becomes @samurai_front);
the blocks keep their types and order; Make it N s sets that length; a beat lands inside the shot;
the note is one short first-person line with no price; the words are shorter for Tighten; a question
offers a real choice or asks for a missing fact, never one option that restates the press (skye.v3).
The `proceed` cases are drafts that must come back as drafts (the owner's empty script, 2026-10-15).
The `length` cases (since skye.v6, live test 2026-11-18) are page drafts and fits that must land on their
length by the band's rule (writer.rough_seconds): within max(3 s, a fifth) of the target, never far over.
A shorter version (Tighten, Make it N s) keeps every spoken line word for word (since skye.v7, UAT round 3).
The `v9` cases (since skye.v9, features/claude-layer.clan) run through the writer itself, so the relay's part is scored
too: one call per press (no re-ask), a draft that runs long says so in its note, the model's own answer writes no
quoted speech into a shot's action, and a draft never says what contradicts a card or breaks a brand's imagery ban
(`never`). They carry the cards and the brand context the relay would send; they are not recorded yet.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))

from writer import (PROMPT_VERSION, ModelWriter, PassthroughWriter, added_speech, empty_nudge, rough_seconds,  # noqa: E402
                    settle, too_long)

CASES = HERE / "skye_cases.json"
RECORDED = HERE / "recorded" / PROMPT_VERSION
BASE = "sha256:" + "e" * 64
MENTION = re.compile(r"(?<![\w@])@([a-z][a-z0-9]{1,23}(?:_[a-z0-9][a-z0-9-]{0,31})?)")
PRICE = re.compile(r"\$|\bcosts?\b|\bprice\b|\bfree\b", re.I)


def load() -> dict:
    return json.loads(CASES.read_text())


def request(case: dict, intent: str) -> dict:
    lines = case["lines"] if intent != "draft" or case.get("intent") else [{"type": "action", "text": case["lines"][0]["text"].split(". ")[0]}]
    write = {
        "intent": intent, "target": {"kind": "scene" if intent == "draft" or case.get("target") == "scene" else "shot", "id": "shot_00000000000000000000000001"},
        "base_hash": BASE, "lines": lines,
        "context": {"script_title": case["title"], "target_s": case["target_s"], "neighbours": case.get("neighbours", ""), "refs": case["refs"]},
    }
    if intent == "fit_seconds":
        write["seconds"] = case["seconds"]
    if case.get("instruction"):
        write["instruction"] = case["instruction"]
    if intent == "instruct":
        write["mode"] = "revise"
    inp: dict = {"write": write}
    if case.get("context"):
        inp["context"] = case["context"]
    return {"op": "write", "jobId": f"job_{case['id']}_{intent}", "input": inp}


class CaseCards:
    """The cards a v9 case carries, as the relay's Cards.attach() would give them (no picture is looked at)."""

    def __init__(self, case: dict):
        self.cards = case.get("cards") or {}

    def attach(self, refs, job_id=""):
        from cards import Attached
        return Attached(refs=[{**r, "card": self.cards[r["name"]]} if r["name"] in self.cards else dict(r) for r in refs])


class Counting:
    """A model port that counts its calls and keeps the model's own last answer (before the relay touched it)."""

    def __init__(self, port):
        self.port, self.calls, self.reply = port, 0, None

    def call(self, *a, **kw):
        self.calls += 1
        self.reply = self.port.call(*a, **kw)
        return json.loads(json.dumps(self.reply))


def through_writer(port, case: dict, intent: str) -> dict:
    """One press through ModelWriter on `port` (a live port or a Replay), with the case's cards: the relay's answer,
    with the calls it took (`_calls`) and the model's own answer (`_raw`) for the checks."""
    from contracts_dir import contracts_dir
    counting = Counting(port)
    out = ModelWriter(counting, contracts_dir()).write(request(case, intent), cards=CaseCards(case) if case.get("cards") else None)
    return {**out, "_calls": counting.calls, "_raw": counting.reply}


def score(case: dict, intent: str, out: dict) -> dict[str, bool]:
    req = request(case, intent)["input"]["write"]
    writes = out.get("writes") or []
    checks: dict[str, bool] = {"answers": bool(writes) != bool(out.get("question"))}
    if out.get("question"):
        checks["no empty ask"] = not empty_nudge(out["question"])
    if case.get("intent"):
        checks["drafts"] = bool(writes)
    if not writes:
        if case.get("since") == "skye.v9":
            checks["one call"] = out.get("_calls", 1) == 1
        return checks
    d = writes[0]
    words = " ".join(x["text"] for x in d["lines"])
    before = " ".join(x["text"] for x in req["lines"])
    names_before = set(MENTION.findall(before))
    known = {r["name"] for r in req["context"]["refs"]}
    checks["keeps @names"] = names_before <= set(MENTION.findall(words))
    # Never a view in place of the whole character the words name (owner 2026-10-15: @samurai became
    # @samurai_front, @samurai_side… line by line).
    bare = {n for n in names_before if "_" not in n}
    checks["no swapped @name"] = not any("_" in n and n.split("_", 1)[0] in bare and n not in names_before
                                         for n in MENTION.findall(words))
    checks["invents no @name"] = set(MENTION.findall(words)) <= (names_before | known)
    checks["hash and target"] = d["base_hash"] == BASE and d["target"] == req["target"]
    if intent != "draft" and not (intent == "fit_seconds" and req["target"]["kind"] == "scene"):  # a scene fit cuts beats
        checks["blocks in order"] = [x["type"] for x in d["lines"]] == [x["type"] for x in req["lines"]]
    checks["note"] = 0 < len(d["note"]) <= 200 and not PRICE.search(d["note"])
    if intent == "tighten":
        checks["shorter"] = len(words) < len(before)
    if intent == "fit_seconds":
        checks["length"] = d.get("duration_s") == req["seconds"]
    if req["target"]["kind"] == "scene" and intent in ("draft", "fit_seconds"):
        # One rule with the band (skye.v6 rule 10): the page lands on its length, never far over.
        goal = req.get("seconds") if intent == "fit_seconds" else req["context"]["target_s"]
        about = rough_seconds(d["lines"])
        checks["fits the length"] = about <= goal + max(3.0, goal * 0.2) and (intent != "draft" or about >= goal * 0.5)
    if intent in ("tighten", "fit_seconds"):
        # A shorter version keeps every spoken line word for word (skye.v7 rule 11; UAT round 3 R3-F7: "Make it
        # 10 seconds" cut the line the person had just asked for).
        spoken = [x["text"].strip() for x in req["lines"] if x["type"] == "dialogue"]
        kept = {x["text"].strip() for x in d["lines"] if x["type"] == "dialogue"}
        checks["keeps the spoken lines"] = all(t in kept for t in spoken)
    if intent in ("add_beat", "write_vo"):
        beats = d.get("new_beats") or []
        checks["a beat"] = len(beats) >= 1 and all(b["at_s"] <= 30 for b in beats)
        if intent == "write_vo":
            checks["vo"] = any(b["kind"] == "vo" for b in beats)
    if case.get("since") == "skye.v9":
        checks.update(score_v9(case, intent, out, req))
    return checks


def score_v9(case: dict, intent: str, out: dict, req: dict) -> dict[str, bool]:
    """skye.v9's checks (features/claude-layer.clan): one call per press, a note when long, no quoted speech in a shot's
    action in the model's own answer, and nothing the case says never to write (a card contradicted, a ban broken)."""
    checks = {"one call": out.get("_calls", 1) == 1}
    over = too_long(req, out)
    if over:
        checks["a note when long"] = "This runs about" in out["writes"][0]["note"]
    raw = settle({"write": req}, out["_raw"]) if out.get("_raw") else out
    checks["no speech in the action"] = added_speech(req, raw) is None
    if case.get("never"):
        words = " ".join(x["text"] for x in out["writes"][0]["lines"]).lower()
        checks["never says"] = not any(n.lower() in words for n in case["never"])
    return checks


class Replay:
    """A model port that answers with a recorded reply."""

    def __init__(self, reply: dict):
        self.reply = reply

    def call(self, *a, **kw):
        return json.loads(json.dumps(self.reply))


def run(writer, data: dict, cases=None) -> dict:
    table: dict[str, dict] = {}
    for case in data["cases"]:
        if cases and case["id"] not in cases:
            continue
        for intent in data["intents"]:
            out = writer(case, intent)
            if out is None:
                continue
            table[f"{case['id']}/{intent}"] = score(case, intent, out)
    for case in data.get("proceed", []) + data.get("length", []) + data.get("v9", []):
        if cases and case["id"] not in cases:
            continue
        out = writer(case, case["intent"])
        if out is not None:
            table[f"{case['id']}/{case['intent']}"] = score(case, case["intent"], out)
    return table


def report(table: dict) -> str:
    checks = [ok for row in table.values() for ok in row.values()]
    lines = [f"{sum(checks)}/{len(checks)} checks over {len(table)} drafts"]
    for key, row in table.items():
        bad = [k for k, ok in row.items() if not ok]
        if bad:
            lines.append(f"  ✗ {key}: {', '.join(bad)}")
    return "\n".join(lines)


def main(argv=None) -> int:
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)
    rec = sub.add_parser("record")
    rec.add_argument("--case", action="append")
    sc = sub.add_parser("score")
    sc.add_argument("--passthrough", action="store_true")
    args = ap.parse_args(argv)
    data = load()
    if args.cmd == "record":
        from director.claude import PER_CLICK, build_wire, settings_from_env
        from director.model import ModelPort
        wire = build_wire(settings_from_env())
        port = ModelPort(wire, model=PER_CLICK, timeout=120)  # the relay's: Skye asks the director's model

        class Keep:
            def call(self, *a, **kw):
                self.reply = port.call(*a, **kw)
                return self.reply

        keep = Keep()
        RECORDED.mkdir(parents=True, exist_ok=True)

        def live(case, intent):
            out = through_writer(keep, case, intent)
            (RECORDED / f"{case['id']}.{intent}.json").write_text(json.dumps({"model": PER_CLICK, "reply": keep.reply}, indent=1) + "\n")
            return out
        print(report(run(live, data, args.case)))
        return 0
    if args.passthrough:
        print(report(run(lambda c, i: PassthroughWriter().write(request(c, i)), data)))
        return 0

    def replay(case, intent):
        p = RECORDED / f"{case['id']}.{intent}.json"
        if not p.exists():
            return None  # unrecorded (the v9 cases until a person records them): skipped
        return through_writer(Replay(json.loads(p.read_text())["reply"]), case, intent)
    table = run(replay, data)
    print(report(table) if table else f"No recordings in {RECORDED}: run `record` with the eval key first.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
