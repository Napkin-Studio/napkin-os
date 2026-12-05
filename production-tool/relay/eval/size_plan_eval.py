"""The size planner's eval (features/art-director.clan, slice F): the same plan requests through the rules
(PassthroughPlanner) and each recorded reply, scored by checks in code, offline.

  uv run python -m eval.size_plan_eval record size_plan.v1 --model sonnet   # live, on the configured wire
  uv run python -m eval.size_plan_eval score                                # replays every recording

`record` calls the model on the configured wire (a paid call: only on the owner's say) and keeps each raw reply under
eval/recorded/<version>/<case>.json. `score` and the test (tests/test_size_plan_eval.py) only replay them, so CI
makes no model call. A recording made by hand rather than by a model says so in its "model" field; the folder holds
the reply only, so it replays under today's settle exactly as a model's would.

Each case is one channel's sizes as the web sends them (eval/size_plan_cases.json); the models and their ratios come
from the Runway sheet with every maker on. The checks, on the reply as the model gave it (before the relay settles it,
so a clamp never hides a box outside the safe area) and on what the relay keeps:
- valid: the reply matches the planner's schema and answers every size.
- method_allowed: every method is one the size can run.
- model_valid: a paid method's model is one the sheet has for it, and a redraw's model draws the size's shape (the
  relay would not move it: sizeplan.nearest_model).
- boxes_in_safe: the line's and the logo's boxes sit inside the safe area.
- line_reads: the line's box is tall enough for how far away the size is read (READ_MIN, a share of its height).
- no_type_in_scene: no scene sentence asks for type in the picture (formats.scene_clause drops none).
- words: every size has its plan in plain words, without a crew name.
- line_top (a case that expects it): the line's box is in the top half of the size.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))

import formats  # noqa: E402
import sizeplan  # noqa: E402
from director.model import ModelPort, Reply  # noqa: E402
from providers import load_sheet  # noqa: E402

CASES = HERE / "size_plan_cases.json"
RECORDED = HERE / "recorded"
MODELS = {"haiku": "eu.anthropic.claude-haiku-4-5-20251001-v1:0", "sonnet": "eu.anthropic.claude-sonnet-5-5"}
READ_MIN = {"phone": 0.03, "arm": 0.02, "2m": 0.05, "50m": 0.12}  # the line box's least height, share of the size's
CREW = re.compile(r"\b(?:Wren|Dex|Rhea|Skye|Edie|Ellis|Jude|Fin|Nell)\b")
EPS = 0.005


def load() -> dict:
    return json.loads(CASES.read_text())


def sheet_models() -> tuple[dict[str, list[str]], dict[str, list[str]]]:
    """The resize models by method and their ratios, from the Runway sheet with every maker on."""
    sheet = load_sheet("runway")
    spec = sheet["ops"]["resize"]
    models: dict[str, list[str]] = {}
    ratios: dict[str, list[str]] = {}
    for s in [spec, *spec.get("alternates", [])]:
        models.setdefault(s["method"], []).append(s["model"])
        ratios[s["model"]] = [r["ratio"] for r in sheet["models"][s["model"]].get("ratios") or []
                              if r.get("ratio") != "auto" and r.get("tier") in (None, "1K", "2K")]
    return models, ratios


def request(case: dict) -> dict:
    rz = {"step": "plan", "masterSize": case["masterSize"], "protect": case.get("protect") or [], "sizes": case["sizes"],
          "copy": case.get("copy") or {}}
    if case.get("notes"):
        rz["notes"] = case["notes"]
    return {"jobId": case["id"], "input": {"resize": rz}}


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
    """A port that keeps the model's raw answer beside handing it to the planner."""

    def __init__(self, port):
        self.port, self.raw = port, None
        self.model = getattr(port, "model", "unknown")

    def call(self, *a, **kw):
        self.raw = self.port.call(*a, **kw)
        return self.raw


def answer(case: dict, version: str, wire=None, model: str = MODELS["sonnet"]) -> dict:
    """{"raw": the model's answer or None, "plan": what the relay keeps} or {"error": ...}."""
    models, ratios = sheet_models()
    req = request(case)
    if version == "passthrough":
        return {"raw": None, "plan": sizeplan.PassthroughPlanner().plan(req, None, models)}
    port = Keep(ModelPort(wire, model, timeout=120.0))
    try:
        plan = sizeplan.SizePlanner(port, prompt_version=version).plan(req, None, models, ratios)
    except Exception as e:  # the port refused the reply (not the schema) or the call failed
        return {"error": str(e)[:300]}
    return {"raw": port.raw, "plan": plan}


def _inside(box: dict, safe: dict) -> bool:
    return (box["x"] >= safe["x"] - EPS and box["y"] >= safe["y"] - EPS
            and box["x"] + box["w"] <= safe["x"] + safe["w"] + EPS and box["y"] + box["h"] <= safe["y"] + safe["h"] + EPS)


def score(case: dict, out: dict) -> dict:
    """Each check: True passes. A refused reply fails every check (the relay falls back to the rules)."""
    if "error" in out:
        return {"valid": False}
    models, ratios = sheet_models()
    sizes = {s["sizeId"]: s for s in case["sizes"]}
    raw = out["raw"]
    given = {a["sizeId"]: a for a in (raw["sizes"] if raw else out["plan"]["sizes"])}
    flat = [{**a, **(a.get("boxes") or {})} for a in given.values()]  # the rules' plan keeps boxes under "boxes"
    res = {"valid": set(given) == set(sizes)}
    res["method_allowed"] = all(a["method"] in sizes[a["sizeId"]]["methods"] for a in flat if a["sizeId"] in sizes)

    def model_ok(a: dict) -> bool:
        if a["method"] not in sizeplan.PAID:
            return True
        m = a.get("model")
        if m not in models.get(a["method"], []):
            return False
        allowed = models[a["method"]]
        return a["method"] != "regenerate" or sizeplan.nearest_model(m, allowed, ratios, sizes[a["sizeId"]]["delivery"]) == m
    res["model_valid"] = all(model_ok(a) for a in flat if a["sizeId"] in sizes)
    res["boxes_in_safe"] = all(_inside(a[k], sizes[a["sizeId"]].get("safe") or {"x": 0, "y": 0, "w": 1, "h": 1})
                               for a in flat if a["sizeId"] in sizes for k in ("line", "logo") if a.get(k))
    res["line_reads"] = all(a["line"]["h"] >= READ_MIN.get(sizes[a["sizeId"]].get("readAt") or "phone", 0.03)
                            for a in flat if a["sizeId"] in sizes and a.get("line"))
    res["no_type_in_scene"] = all(" ".join((a.get("scene") or "").split()).rstrip(".") == formats.scene_clause(a.get("scene")).rstrip(".")
                                  for a in flat if a.get("scene"))
    res["words"] = all((a.get("words") or "").strip() and not CREW.search(a["words"]) for a in flat)
    if (case.get("expect") or {}).get("line_top"):
        res["line_top"] = all(a.get("line") and a["line"]["y"] + a["line"]["h"] / 2 < 0.5 for a in flat)
    return res


def recorded(label: str, case_id: str) -> dict | None:
    p = RECORDED / label / f"{case_id}.json"
    if not p.exists():
        return None
    rec = json.loads(p.read_text())
    rec.setdefault("version", label)
    return rec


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
    rec.add_argument("--model", default="sonnet", choices=sorted(MODELS))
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
    versions = ["passthrough"] + sorted(p.name for p in RECORDED.glob("size_plan.*") if p.is_dir())
    for v, rows in table(data, versions).items():
        ok, n = totals(rows)
        print(f"{v:14} {ok:3}/{n:<3}", "  ".join(f"{cid}:{sum(r.values())}/{len(r)}" for cid, r in rows.items()))


if __name__ == "__main__":
    main()
