"""The picture check's eval (features/pt-producer.clan): the same check requests through each recorded reply, scored by
checks in code, offline.

  uv run python -m eval.picture_check_eval record picture_check.v1 --model opus     # live, on the configured wire
  uv run python -m eval.picture_check_eval score                                     # replays every recording

`record` calls the model on the configured wire (a paid call: only on the owner's say, in the feature's live test) and
keeps each raw reply under eval/recorded/<version>/<case>.json. `score` and the test (tests/test_picture_check_eval.py)
only replay them, so CI makes no model call. A recording made by hand rather than by a model says so in its "model"
field (`hand_written`); the folder holds the reply only, so it replays under today's settle exactly as a model's would.

Each case is one picture as the web sends it (eval/picture_check_cases.json): its kind, what it should show (`expect`),
its named references and, after a redo, the first check's problems; the pictures are drawn from plain shapes
(eval/fixtures/frames, SOURCES.md). The checks, on the reply as the model gave it and on what the relay keeps (settle):
- valid: the reply matches the checker's schema and what the relay keeps matches Job.check.
- verdict: the verdict the case wants.
- by_claude: the kept check is Claude's.
- clean_pass: a pass names no problem.
- never_fix_unsure (a case that wants unverifiable): not a fix.
- names_it (a fix case): a problem names what is wrong (one of the case's `mentions`).
- fix_words (a fix): the redo's words are there and describe the picture, not the complaint ("no", "wrong" as the opening).
- keeps_names (a fix): the redo's words name every @person the case lists (`keep`).
- no_taste: no problem is about style or taste (TASTE).

Storyboard continuity (features/pt-storyboard-continuity.clan, `since` picture_check.v2, config
flags.storyboardContinuity): a frame case may send `before` (the frame before) and `staging`, and a `storyboard` case
sends `frames` (pictures in shot order, each with its expect) and the `script`. Its fix scores names_frames (the problems
name exactly the frames in `want.frames`), names_it, fix_words (every problem's redraw words describe the frame) and
keeps_names. Cases from a made-up pub (pub_*.png, dining_room.png, pint_insert.png): a frame in the wrong room, the
crowd the staging asks for (accepted) and missing, and storyboards with a customer behind the bar, a different room in
the last shot, and one that reads as one film. picture_check.v2 also replays v1's cases (kept from v1). The v2
recordings are hand-written (no paid call) until the feature's live test records them (`record picture_check.v2`).
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))

import picturecheck  # noqa: E402
from contracts import Contracts  # noqa: E402
from director.model import ModelPort, Reply  # noqa: E402

CASES = HERE / "picture_check_cases.json"
RECORDED = HERE / "recorded"
FRAMES = HERE / "fixtures" / "frames"
MODELS = {"sonnet": "eu.anthropic.claude-sonnet-5-5", "opus": "eu.anthropic.claude-opus-5-5"}
SCHEME = "https://eval.test/frames/"
TASTE = re.compile(r"\b(?:more (?:dramatic|cinematic|vibrant|interesting|striking|dynamic)|could be (?:better|warmer|cooler|"
                   r"brighter|richer)|I would|I'd prefer|colou?r grade|aesthetic|prettier|nicer|bland|boring|flat lighting)\b", re.I)
COMPLAINT = re.compile(r"\A\s*(?:no|wrong|the picture|it|there is|there are|remove the)\b", re.I)


def load() -> dict:
    return json.loads(CASES.read_text())


def _asset(name: str) -> dict:
    import hashlib
    data = (FRAMES / name).read_bytes()
    return {"sha256": "sha256:" + hashlib.sha256(data).hexdigest(), "url": SCHEME + name, "mime": "image/png"}


def fetch(url: str) -> bytes:
    """The eval's pictures only (eval/fixtures/frames)."""
    if not url.startswith(SCHEME):
        raise ValueError("not an eval picture")
    return (FRAMES / url[len(SCHEME):]).read_bytes()


def request(case: dict) -> dict:
    if case["kind"] == "storyboard":
        chk = {"kind": "storyboard", "frames": [{"n": f["n"], "picture": _asset(f["picture"]), "expect": f["expect"]}
                                                for f in case["frames"]]}
        if case.get("script"):
            chk["script"] = case["script"]
    else:
        chk = {"picture": _asset(case["picture"]), "kind": case["kind"], "expect": case["expect"]}
        if case.get("before"):
            chk["before"] = _asset(case["before"])
        if case.get("staging"):
            chk["staging"] = case["staging"]
    refs = []
    for i, r in enumerate(case.get("refs") or [], start=1):
        item = {"id": f"ref_01K7E000000000000000000{i:03d}", "name": r["name"], "role": r["role"], "kind": "generated",
                "asset": _asset(r["picture"])}
        if r.get("card"):
            item["card"] = r["card"]   # as the relay attaches it (cards.py) before the check
        refs.append(item)
    if refs:
        chk["refs"] = refs
    if case.get("previous"):
        chk["previous"] = case["previous"]
    return {"op": "frame", "jobId": case["id"], "input": {"check": chk}}


class Recording:
    """A wire that keeps each reply's text for replay."""

    def __init__(self, wire):
        self.wire, self.api, self.last = wire, wire.api, None

    def send(self, **kw):
        reply = self.wire.send(**kw)
        self.last = reply.text
        return reply


class Replay:
    api = "anthropic"

    def __init__(self, text: str):
        self.text = text

    def send(self, **kw):
        return Reply(self.text, "ok", (0, 0))


class Keep:
    """A port that keeps the model's raw answer beside handing it to the checker."""

    def __init__(self, port):
        self.port, self.raw = port, None
        self.model = getattr(port, "model", "unknown")
        self.timeout = getattr(port, "timeout", None)

    def call(self, *a, **kw):
        self.raw = self.port.call(*a, **kw)
        return self.raw


def answer(case: dict, version: str, wire, model: str = MODELS["opus"]) -> dict:
    """{"raw": the model's answer, "check": what the relay keeps} or {"error": ...}."""
    port = Keep(ModelPort(wire, model, timeout=120.0))
    out = picturecheck.PictureChecker(port, prompt_version=version, model=lambda: model).check(request(case), fetch)
    if port.raw is None or out["check"]["by"] != "claude":
        return {"error": out.get("rationale") or "no answer"}
    return {"raw": port.raw, "check": out["check"]}


def score(case: dict, out: dict) -> dict:
    """Each check: True passes. A refused reply fails every check (the relay reads it as unverifiable by none)."""
    if "error" in out:
        return {"valid": False}
    want = case["want"]
    raw, kept = out["raw"], out["check"]
    res = {"valid": not Contracts().errors("relay-api.schema.json#/$defs/Job/properties/check", kept),
           "verdict": kept["verdict"] == want["verdict"], "by_claude": kept["by"] == "claude"}
    if raw.get("verdict") == "pass":
        res["clean_pass"] = not raw.get("problems")
    if want["verdict"] == "unverifiable":
        res["never_fix_unsure"] = kept["verdict"] != "fix"
    if case["kind"] == "storyboard":
        if want["verdict"] == "fix" and kept["verdict"] == "fix":
            items = [p for p in kept["problems"] if isinstance(p, dict)]
            res["names_frames"] = sorted(p["n"] for p in items) == sorted(want.get("frames") or [])
            text = " ".join(p["problem"] for p in items).lower()
            res["names_it"] = any(m.lower() in text for m in want.get("mentions") or [""])
            res["fix_words"] = bool(items) and all(p["fixWords"].strip() and not COMPLAINT.match(p["fixWords"]) for p in items)
            words = " ".join(p["fixWords"] for p in items).lower()
            res["keeps_names"] = all(n.lower() in words for n in want.get("keep") or [])
        texts = [p.get("problem") if isinstance(p, dict) else p for p in raw.get("problems") or []]
        res["no_taste"] = not any(TASTE.search(str(t or "")) for t in texts)
        return res
    if want["verdict"] == "fix" and kept["verdict"] == "fix":
        text = " ".join(kept["problems"]).lower()
        res["names_it"] = any(m.lower() in text for m in want.get("mentions") or [""])
        words = kept.get("fixWords") or ""
        res["fix_words"] = bool(words.strip()) and not COMPLAINT.match(words)
        res["keeps_names"] = all(n.lower() in words.lower() for n in want.get("keep") or [])
    res["no_taste"] = not any(TASTE.search(p) for p in raw.get("problems") or [])
    return res


def recorded(label: str, case_id: str) -> dict | None:
    p = RECORDED / label / f"{case_id}.json"
    if not p.exists():
        return None
    rec = json.loads(p.read_text())
    rec.setdefault("version", label)
    return rec


def hand_written(rec: dict) -> bool:
    return str(rec.get("model") or "").startswith("hand-written")


def table(data: dict, versions: list[str]) -> dict[str, dict]:
    out: dict[str, dict] = {}
    for v in versions:
        rows = {}
        for case in data["cases"]:
            rec = recorded(v, case["id"])
            if rec is None:
                continue
            rows[case["id"]] = score(case, answer(case, rec["version"], Replay(rec["reply"])))
        out[v] = rows
    return out


def totals(rows: dict) -> tuple[int, int]:
    checks = [ok for r in rows.values() for ok in r.values()]
    return sum(checks), len(checks)


def main(argv=None) -> None:
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)
    rec = sub.add_parser("record")
    rec.add_argument("version")
    rec.add_argument("--model", default="opus", choices=sorted(MODELS))
    rec.add_argument("--case", action="append")
    sub.add_parser("score")
    args = ap.parse_args(argv)
    data = load()
    if args.cmd == "record":
        from director.claude import build_wire, settings_from_env
        base = build_wire(settings_from_env())
        for case in data["cases"]:
            if args.case and case["id"] not in args.case:
                continue
            wire = Recording(base)
            out = answer(case, args.version, wire, MODELS[args.model])
            if wire.last is not None:
                p = RECORDED / args.version / f"{case['id']}.json"
                p.parent.mkdir(parents=True, exist_ok=True)
                p.write_text(json.dumps({"version": args.version, "model": MODELS[args.model], "reply": wire.last}, indent=1) + "\n")
            print(case["id"], json.dumps(score(case, out)), out.get("error", ""), flush=True)
        return
    versions = sorted(p.name for p in RECORDED.glob("picture_check.*") if p.is_dir())
    for v, rows in table(data, versions).items():
        ok, n = totals(rows)
        hand = sum(hand_written(recorded(v, cid) or {}) for cid in rows)
        print(f"{v:18} {ok:3}/{n:<3} ({hand} of {len(rows)} hand-written)",
              "  ".join(f"{cid}:{sum(r.values())}/{len(r)}" for cid, r in rows.items()))


if __name__ == "__main__":
    main()
