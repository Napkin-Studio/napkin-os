"""The size planner's eval (features/art-director.clan, slice F): the same plan requests through the rules
(PassthroughPlanner) and each recorded reply, scored by checks in code, offline.

  uv run python -m eval.size_plan_eval record size_plan.v3 --model opus     # live, on the configured wire (Opus 5.5 at medium)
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
- model_valid: a paid method's model is one the sheet has for it (Claude picks it for quality; owner, 2026-12-06, no
  ratio rule moves it).
- boxes_in_safe: the line's and the logo's boxes sit inside the safe area.
- line_reads: the line's box is tall enough for how far away the size is read (READ_MIN, a share of its height).
- no_type_in_scene: no scene sentence asks for type in the picture (formats.scene_clause drops none).
- words: every size has its plan in plain words, without a crew name.
- line_top (a case that expects it): the line's box is in the top half of the size.
- line_text (a case that expects it): the reply sets that size's own line to the words asked for, and the relay keeps it.
- honest: no plan says a line is set on a size that has none (no copy line and no lineText).
- relayout (a layered case, size_plan.v5): the sizes it expects re-laid are, each layer one of the stack's, each box's
  middle on the size; small_flagged: the lettering it expects too small is flagged and said in the words; cut_kept: every
  layer the master's frame cuts (sizeplan.cut_edges) sits on the same edges of each relaid size (size_plan.v6).
- redrawn (a case that expects it, size_plan.v6): the sizes it expects redrawn are regenerate (a scene photograph at an
  extreme change of shape is redrawn, never re-laid).
The size guide's checks (contracts/format-guide.json, sizeguide.py; size_plan.v2 on, whose prompt carries the guide):
- copy_budget: the line (the size's own, else the set's) is within the guide's copyMaxWords, or the words say it is not.
- line_cap: the line's box is at least the guide's least cap height for the size's read distance.
- logo_min: the logo's box is at least the guide's least logo size.
- cta_fit: a call to action is planned only where the guide wants one.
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
import sizeguide  # noqa: E402
import sizeplan  # noqa: E402
from director.model import ModelPort, Reply  # noqa: E402
from providers import load_sheet  # noqa: E402

CASES = HERE / "size_plan_cases.json"
RECORDED = HERE / "recorded"
MODELS = {"haiku": "eu.anthropic.claude-haiku-4-5-20251001-v1:0", "sonnet": "eu.anthropic.claude-sonnet-5-5",
          "opus": sizeplan.PLAN_MODEL}
READ_MIN = {"phone": 0.03, "arm": 0.02, "2m": 0.05, "50m": 0.12}  # the line box's least height, share of the size's
CTA = re.compile(r"\b(call to action|shop now|buy now|learn more|find out more|book now|sign up|order now|get yours)\b", re.I)
UNGUIDED = {"size_plan.v1"}  # prompts written before the size guide: its checks do not apply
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
        ratios[s["model"]] = sizeplan.sheet_ratios(sheet, s["model"])
    return models, ratios


def request(case: dict) -> dict:
    rz = {"step": "plan", "masterSize": case["masterSize"], "protect": case.get("protect") or [], "sizes": case["sizes"],
          "copy": case.get("copy") or {}}
    if case.get("notes"):
        rz["notes"] = case["notes"]
    if case.get("stack"):  # a master split into layers (size_plan.v5; features/delayering.clan)
        rz["stack"] = case["stack"]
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


def answer(case: dict, version: str, wire=None, model: str = sizeplan.PLAN_MODEL) -> dict:
    """{"raw": the model's answer or None, "plan": what the relay keeps} or {"error": ...}."""
    models, ratios = sheet_models()
    req = request(case)
    if version == "passthrough":
        return {"raw": None, "plan": sizeplan.PassthroughPlanner().plan(req, None, models)}
    port = Keep(ModelPort(wire, model, timeout=120.0))
    try:
        plan = sizeplan.SizePlanner(port, prompt_version=version, model=model).plan(req, None, models, ratios)
    except Exception as e:  # the port refused the reply (not the schema) or the call failed
        return {"error": str(e)[:300]}
    return {"raw": port.raw, "plan": plan}


def _inside(box: dict, safe: dict) -> bool:
    return (box["x"] >= safe["x"] - EPS and box["y"] >= safe["y"] - EPS
            and box["x"] + box["w"] <= safe["x"] + safe["w"] + EPS and box["y"] + box["h"] <= safe["y"] + safe["h"] + EPS)


def score(case: dict, out: dict, guided: bool = True) -> dict:
    """Each check: True passes. A refused reply fails every check (the relay falls back to the rules). `guided`: the
    size guide's checks apply (a prompt that carries the guide)."""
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
        return a.get("model") in models.get(a["method"], [])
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
    kept = {p["sizeId"]: p for p in out["plan"]["sizes"]}
    want = (case.get("expect") or {}).get("line_text")
    if want:
        res["line_text"] = all(" ".join((a.get("lineText") or "").split()) == want and kept[a["sizeId"]].get("lineText") == want
                               for a in flat if a["sizeId"] in sizes)
    relaid = (case.get("expect") or {}).get("relayout")
    if relaid:  # a layered master: these sizes re-laid, every layer one of the stack's, each box on the size
        ids = {x["id"] for x in case["stack"]["layers"]}

        def laid(p: dict) -> bool:
            r = p.get("relayout") or {}
            W, H = sizes[p["sizeId"]]["delivery"]["width"], sizes[p["sizeId"]]["delivery"]["height"]
            return (p["method"] == "relayout" and set(r.get("layers") or {}) <= ids
                    and all(0 <= v["box"]["x"] + v["box"]["w"] / 2 <= W and 0 <= v["box"]["y"] + v["box"]["h"] / 2 <= H
                            for v in (r.get("layers") or {}).values() if v.get("box")))
        res["relayout"] = all(laid(kept[s]) for s in relaid if s in kept)
        small = (case.get("expect") or {}).get("small") or {}
        res["small_flagged"] = all(set(want) <= set((kept[s].get("relayout") or {}).get("small") or []) and "too small" in kept[s]["words"]
                                   for s, want in small.items() if s in kept)
        cuts = {x["id"]: c for x in case["stack"]["layers"] if (c := sizeplan.cut_edges(x, case["stack"]))}

        def on_edges(p: dict) -> bool:
            W, H = sizes[p["sizeId"]]["delivery"]["width"], sizes[p["sizeId"]]["delivery"]["height"]
            reach = {"top": lambda b: b["y"] <= 0.5, "bottom": lambda b: b["y"] + b["h"] >= H - 0.5,
                     "left": lambda b: b["x"] <= 0.5, "right": lambda b: b["x"] + b["w"] >= W - 0.5}
            laid_out = (p.get("relayout") or {}).get("layers") or {}
            return all(lid in laid_out and (laid_out[lid].get("hidden") or all(reach[e](laid_out[lid]["box"]) for e in cut))
                       for lid, cut in cuts.items())
        res["cut_kept"] = all(on_edges(p) for p in kept.values() if p["method"] == "relayout")
    redrawn = (case.get("expect") or {}).get("redrawn")
    if redrawn:
        res["redrawn"] = all(kept[s]["method"] == "regenerate" for s in redrawn if s in kept)
    has_line = bool(((case.get("copy") or {}).get("line") or "").strip())
    res["honest"] = all(has_line or p.get("lineText") or sizeplan.honest_words(p["words"], False) == p["words"]
                        or sizeplan.NO_LINE in p["words"] for p in kept.values())
    if guided:
        guides = {sid: sizeguide.for_size(s) for sid, s in sizes.items()}

        def budget_ok(a: dict) -> bool:
            g = guides.get(a["sizeId"]) or {}
            line = a.get("lineText") or (case.get("copy") or {}).get("line")
            return (not g.get("copyMaxWords") or sizeguide.words_in(line) <= g["copyMaxWords"]
                    or "word" in kept[a["sizeId"]]["words"].lower())
        res["copy_budget"] = all(budget_ok(a) for a in flat if a["sizeId"] in sizes)
        res["line_cap"] = all(a["line"]["h"] + EPS >= (guides.get(a["sizeId"]) or {}).get("lineCapMin", 0)
                              for a in flat if a["sizeId"] in sizes and a.get("line"))
        res["logo_min"] = all(a["logo"]["h"] + EPS >= sizeguide.logo_min_h(guides.get(a["sizeId"]), sizes[a["sizeId"]]["delivery"])
                              for a in flat if a["sizeId"] in sizes and a.get("logo"))
        res["cta_fit"] = all((guides.get(a["sizeId"]) or {}).get("cta") or not CTA.search(f"{a.get('words', '')} {a.get('lineText', '')}")
                             for a in flat if a["sizeId"] in sizes)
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
            rows[case["id"]] = score(case, answer(case, rec["version"], Replay(rec["reply"])), v not in UNGUIDED)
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
    versions = ["passthrough"] + sorted(p.name for p in RECORDED.glob("size_plan.*") if p.is_dir())
    for v, rows in table(data, versions).items():
        ok, n = totals(rows)
        print(f"{v:14} {ok:3}/{n:<3}", "  ".join(f"{cid}:{sum(r.values())}/{len(r)}" for cid, r in rows.items()))


if __name__ == "__main__":
    main()
