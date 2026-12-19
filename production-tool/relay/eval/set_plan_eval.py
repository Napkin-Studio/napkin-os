"""The Set agent's eval (features/set-plan-relay.clan): the same set_plan calls through the passthrough and each
recorded reply, scored by checks in code, offline.

  uv run python -m eval.set_plan_eval record set_plan.v1 --model opus          # live, on the configured wire: paid
  uv run python -m eval.set_plan_eval score                                    # replays every recording

`record` calls the model on the configured wire (a paid call: only on the owner's say) with each step's own model and
effort (setplan.route: Opus 5.5 at medium for a layout, low for a fix round; --effort overrides), and keeps each raw
reply with its time, its tokens and what it cost under eval/recorded/<version>/<case>.json. `score` and the test
(tests/test_set_plan_eval.py) only replay them, so CI makes no model call. Before any real use the recordings are
written by hand (their "model" says so) from the contracts' example festival: they hold the reply only, so they replay
under today's settle exactly as a model's would, and a live recording of the same case replaces one. UAT runs with
flags.set on and NAPKIN_RECORD_DIR set add real calls (director/metrics.py record: model_calls.jsonl, purpose
set_plan); `import` turns those into recordings of new cases.

Each case is one call as the browser sends it (eval/set_plan_cases.json): a step, the set it is made on (built from the
example festival), the person's words and the issues of a fix round. The checks, on the reply as the model gave it (so
settle never hides a mistake) and on what the relay keeps:
- valid: the reply matches the planner's schema (setplan.output_schema).
- clean: settle drops nothing: every id, kind, field and value is one the set takes.
- pins_kept: no change to a pinned item's locked fields, no pinned item removed, nothing pinned added.
- step_kinds: every added item is of a kind the step adds.
- whys: every item the proposal keeps has its why.
- words: plain words for the person, within WORDS_MAX, without a crew name.
- expects (per case): the kinds it must add, the ids it must touch or leave alone, at least min_add new items, at most
  max_changes changes (a fix changes little), a word the words must hold.
- in_time (a live recording): the call ended inside the room less what the relay keeps to settle (ROOM_S - SETTLE_S).
The score prints each case's tokens and cost per round (agent_cost.py), so a model or an effort is weighed on both.
"""

from __future__ import annotations

import argparse
import copy
import json
import re
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))

import agent_cost  # noqa: E402
import setplan  # noqa: E402
from director.model import ModelPort, Reply  # noqa: E402

CASES = HERE / "set_plan_cases.json"
RECORDED = HERE / "recorded"
MODELS = {"opus": setplan.PLAN_MODEL, "sonnet": "eu.anthropic.claude-sonnet-5-5", "haiku": "eu.anthropic.claude-haiku-5-5"}
CREW = re.compile(r"\b(?:Wren|Dex|Rhea|Skye|Edie|Ellis|Jude|Fin|Nell)\b")
BASES = {"empty": (), "site": ("site",), "site+units": ("site", "units"), "festival": ("site", "units", "people")}


def load() -> dict:
    return json.loads(CASES.read_text())


def plan_for(case: dict) -> dict:
    """The set a case is made on: the example festival's items of the base's steps, with the case's edits."""
    festival = setplan.example(setplan.EXAMPLE_PLAN)
    kinds = {k for s in BASES[case["base"]] for k in setplan.STEP_KINDS[s]}
    items = {k: copy.deepcopy(v) for k, v in festival["items"].items() if v["kind"] in kinds}
    for iid, fields in (case.get("edits") or {}).items():
        items[iid] = {**items[iid], **fields}
    return {"name": festival.get("name", "Festival"), "version": 7, "site": festival["site"], "items": items}


def request(case: dict) -> dict:
    sp = {"step": case["step"], "base_version": 7, "plan": plan_for(case)}
    if case.get("words"):
        sp["words"] = case["words"]
    if case.get("issues"):
        sp["issues"] = case["issues"]
    return {"jobId": case["id"], "input": {"setPlan": sp}}


class Replay:
    api = "anthropic"

    def __init__(self, text: str):
        self.text = text

    def send(self, **kw):
        return Reply(self.text, "ok", (0, 0))


class Recording:
    """A wire that keeps each reply's text, time and tokens for replay."""

    def __init__(self, wire):
        self.wire, self.api, self.last, self.secs, self.usage = wire, wire.api, None, None, None

    def send(self, **kw):
        t0 = time.monotonic()
        reply = self.wire.send(**kw)
        self.last, self.secs, self.usage = reply.text, round(time.monotonic() - t0, 2), reply.usage
        return reply


class Keep:
    """A port that keeps the model's raw answer beside handing it to the planner."""

    def __init__(self, port):
        self.port, self.raw = port, None
        self.model = getattr(port, "model", "unknown")

    def call(self, *a, **kw):
        self.raw = self.port.call(*a, **kw)
        return self.raw


def answer(case: dict, version: str, wire=None, model: str | None = None, effort: str | None = None,
           room_s: float = 600.0) -> dict:
    """{"raw": the model's answer or None, "out": what the relay keeps} or {"error": ...}."""
    req = request(case)
    if version == "passthrough":
        return {"raw": None, "out": setplan.PassthroughPlanner().plan(req)}
    # The port as the planner makes it (the schema in the prompt), with a long room: a recording shows how long a call
    # really takes; in_time judges it.
    port = Keep(setplan.call_port(ModelPort(wire, model or setplan.PLAN_MODEL, timeout=180.0), time.monotonic() + 180.0))
    planner = setplan.SetPlanner(port, prompt_version=version, model=model, effort=effort, fix_effort=effort)
    try:
        out = planner.plan(req, room_s=room_s)
    except Exception as e:  # the port refused the reply or the call failed
        return {"error": str(e)[:300]}
    return {"raw": port.raw, "out": out}


def _changes(p: dict) -> int:
    return len(p.get("set") or {}) + len(p.get("add") or []) + len(p.get("remove") or [])


def score(case: dict, got: dict, rec: dict | None = None) -> dict:
    from jsonschema import Draft202012Validator
    if "error" in got:
        return {"valid": False}
    req = request(case)
    sp = req["input"]["setPlan"]
    items = sp["plan"]["items"]
    raw = got["raw"] if got["raw"] is not None else {"proposal": {k: v for k, v in got["out"]["proposal"].items()
                                                                  if k != "base_version"}, "words": got["out"]["words"]}
    prop = raw.get("proposal") or {}
    kept = got["out"]["proposal"]
    res: dict[str, bool] = {}
    res["valid"] = not list(Draft202012Validator(setplan.output_schema()).iter_errors(raw))
    res["clean"] = not got["out"]["dropped"]

    def pin_ok() -> bool:
        for iid, ch in (prop.get("set") or {}).items():
            it = items.get(iid)
            if not isinstance(it, dict) or not isinstance(ch, dict) or "pinned" in ch:
                if isinstance(ch, dict) and "pinned" in ch:
                    return False
                continue
            lock = setplan.locked(it)
            if lock is None and any(f not in setplan.look_fields() for f in ch):
                return False
            if lock and any(f in lock for f in ch):
                return False
        if any(isinstance(items.get(r), dict) and setplan.is_pinned(items[r]) for r in prop.get("remove") or []):
            return False
        return not any(isinstance(a, dict) and a.get("pinned") for a in prop.get("add") or [])
    res["pins_kept"] = pin_ok()
    allowed = set(setplan.STEP_KINDS.get(case["step"]) or setplan.kinds())
    res["step_kinds"] = all(isinstance(a, dict) and a.get("kind") in allowed for a in prop.get("add") or [])
    ids = set(kept["set"]) | {a["id"] for a in kept["add"]} | set(kept["remove"])
    res["whys"] = ids <= set(kept.get("why") or {})
    words = got["out"]["words"]
    res["words"] = bool(words.strip()) and len(words) <= setplan.WORDS_MAX and not CREW.search(words)
    exp = case.get("expect") or {}
    if exp.get("adds"):
        res["adds"] = set(exp["adds"]) <= {a["kind"] for a in kept["add"]}
    if exp.get("touches"):
        res["touches"] = set(exp["touches"]) <= set(kept["set"]) | {a["id"] for a in kept["add"]}
    if exp.get("no_touch"):
        res["no_touch"] = not set(exp["no_touch"]) & ids
    if exp.get("min_add"):
        res["min_add"] = len(kept["add"]) >= exp["min_add"]
    if exp.get("max_changes"):
        res["max_changes"] = _changes(kept) <= exp["max_changes"]
    if exp.get("says"):
        res["says"] = exp["says"].lower() in words.lower()
    if rec and rec.get("secs") is not None:
        res["in_time"] = float(rec["secs"]) <= setplan.ROOM_S - setplan.SETTLE_S
    return res


def recorded(label: str, case_id: str) -> dict | None:
    p = RECORDED / label / f"{case_id}.json"
    if not p.exists():
        return None
    rec = json.loads(p.read_text())
    rec.setdefault("version", label)
    return rec


def cost(rec: dict) -> float:
    """What the recorded call cost (agent_cost.py), 0 for a hand-written one."""
    usage = rec.get("usage") or {}
    return agent_cost.usd({"input_tokens": usage.get("input_tokens"), "output_tokens": usage.get("output_tokens")},
                          rec.get("model"))


def table(data: dict, versions: list[str]) -> dict[str, dict]:
    out: dict[str, dict] = {}
    for v in versions:
        rows = {}
        for case in data["cases"]:
            if v == "passthrough":
                rows[case["id"]] = score(case, answer(case, v))
                continue
            rec = recorded(v, case["id"])
            if rec is None:
                continue
            rows[case["id"]] = score(case, answer(case, rec["version"], Replay(rec["reply"])), rec)
        out[v] = rows
    return out


def totals(rows: dict) -> tuple[int, int]:
    checks = [ok for r in rows.values() for ok in r.values()]
    return sum(checks), len(checks)


def import_calls(path: Path, version: str) -> list[str]:
    """Recordings from a NAPKIN_RECORD_DIR model_calls.jsonl (UAT with flags.set on): each set_plan call's reply, kept
    under eval/recorded/<version>/uat-<job>.json with its model, effort, tokens and the input it was asked with
    (the case to add to set_plan_cases.json by hand, with its expectations)."""
    made = []
    for line in path.read_text().splitlines():
        try:
            row = json.loads(line)
        except ValueError:
            continue
        if row.get("purpose") != setplan.PURPOSE or row.get("stop") != "ok" or not row.get("reply"):
            continue
        name = f"uat-{(row.get('job') or 'job')[-12:]}"
        p = RECORDED / version / f"{name}.json"
        p.parent.mkdir(parents=True, exist_ok=True)
        usage = row.get("usage") or [0, 0]
        p.write_text(json.dumps({"version": version, "model": row.get("model"), "effort": row.get("effort"),
                                 "reply": row["reply"], "usage": {"input_tokens": usage[0], "output_tokens": usage[1]},
                                 "user": row.get("user")}, indent=1) + "\n")
        made.append(name)
    return made


def main(argv=None) -> None:
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)
    rec = sub.add_parser("record")
    rec.add_argument("version")
    rec.add_argument("--model", default="opus", choices=sorted(MODELS))
    rec.add_argument("--effort", default=None, choices=setplan.EFFORTS)
    rec.add_argument("--case", action="append")
    sub.add_parser("score")
    imp = sub.add_parser("import")
    imp.add_argument("jsonl", type=Path)
    imp.add_argument("--version", default=setplan.PROMPT_VERSION)
    args = ap.parse_args(argv)
    data = load()
    if args.cmd == "import":
        print("\n".join(import_calls(args.jsonl, args.version)) or "no set_plan calls")
        return
    if args.cmd == "record":
        from director.claude import build_wire, settings_from_env
        base = build_wire(settings_from_env())
        for case in data["cases"]:
            if args.case and case["id"] not in args.case:
                continue
            wire = Recording(base)
            model = MODELS[args.model]
            effort = args.effort or setplan.route(request(case)["input"]["setPlan"], {})["effort"]
            got = answer(case, args.version, wire, model, effort)
            if wire.last is not None:
                usage = {"input_tokens": (wire.usage or (0, 0))[0], "output_tokens": (wire.usage or (0, 0))[1]}
                r = {"version": args.version, "model": model, "effort": effort, "reply": wire.last, "secs": wire.secs,
                     "usage": usage}
                p = RECORDED / args.version / f"{case['id']}.json"
                p.parent.mkdir(parents=True, exist_ok=True)
                p.write_text(json.dumps(r, indent=1) + "\n")
                print(case["id"], json.dumps(score(case, got, r)), f"{wire.secs}s", f"${cost(r):.4f}", flush=True)
            else:
                print(case["id"], got.get("error", ""), flush=True)
        return
    versions = ["passthrough"] + sorted(p.name for p in RECORDED.glob("set_plan.*") if p.is_dir())
    for v, rows in table(data, versions).items():
        ok, n = totals(rows)
        print(f"{v:14} {ok:3}/{n:<3}", "  ".join(f"{cid}:{sum(r.values())}/{len(r)}" for cid, r in rows.items()))
        if v != "passthrough":
            for cid in rows:
                rec = recorded(v, cid) or {}
                if rec.get("usage"):
                    print(f"  {cid}: {rec.get('secs', '-')}s, {rec['usage'].get('input_tokens')} in, "
                          f"{rec['usage'].get('output_tokens')} out, ${cost(rec):.4f} ({rec.get('model')}, {rec.get('effort')})")


if __name__ == "__main__":
    main()
