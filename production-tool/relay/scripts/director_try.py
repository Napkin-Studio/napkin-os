"""Time every Claude step of the Claude layer on the real model (features/claude-layer.clan, item 15; run by a person).

Every POST /jobs runs in one 60 s Lambda: Dex gets what is left of director.ROOM_S (52 s) less the submit's reserve, at
most 40 s a call (45 s for a plan, Skye, the edit planner and the reader). Opus 5.5 at effort medium is unmeasured, so
this runs one call of each step, as the relay sends it, and prints its seconds against its room:

- Dex per click on generate, frame (with @anchor and @previous attached), region_edit (the picture with the area
  tinted), clip (its first frame) and Auto on an image, from the director.v19 eval cases (eval/director_cases.json);
- a shot list to the clip model, with its continuity sheet;
- a Skye draft (eval/skye_cases.json);
- an edit plan of two masks (editplan.make: the passthrough until the planner lands, timed all the same);
- a document read, with --document (a PDF or a text file; docread.make, likewise).

    cd production-tool/relay
    uv run python scripts/director_try.py                    # says what it would call, calls nothing
    uv run python scripts/director_try.py --go               # Bedrock through the napkin profile (aws sso login --profile napkin)
    uv run python scripts/director_try.py --go --wire local  # your own Claude Code login (scripts/model-local)
    uv run python scripts/director_try.py --go --effort low --steps generate shot_list

What costs money: with --go, one Claude call per step (a few cents each at Opus 5.5 medium; a long document more) on
the napkin AWS account, or on your own login with --wire local. Nothing is sent to Runway and nothing is made. A step
past its room is the signal to set config.json director.efforts.<step> to low before testers use it.
"""

from __future__ import annotations

import argparse
import json
import sys
import time
from pathlib import Path

RELAY = Path(__file__).resolve().parents[1]
for _p in (RELAY, RELAY / "scripts"):
    if str(_p) not in sys.path:
        sys.path.insert(0, str(_p))

from director.claude import PER_CLICK, PROMPTS, ClaudeDirector  # noqa: E402
from director.director import CALL_MAX_S, LONG_CALL_MAX_S, ROOM_S, SUBMIT_RESERVE_S, Director  # noqa: E402
from providers import load_sheets  # noqa: E402
from service import call_with  # noqa: E402

DEX_CASES = {"generate": "v19_auto_image", "frame": "v19_frame_continuity", "region_edit": "v19_region_fill_overlay",
             "clip": "v19_clip_first_frame", "shot_list": "v19_shot_list_continuity"}
STEPS = (*DEX_CASES, "write", "edit_plan", "read")
TIMEOUT_S = 180.0  # long enough to see how long a call really takes, past its room


def parser() -> argparse.ArgumentParser:
    ap = argparse.ArgumentParser(description="Time each Claude step on the real model (nothing is called without --go).")
    ap.add_argument("--go", action="store_true", help="make the calls (paid: a few cents each)")
    ap.add_argument("--wire", choices=("bedrock", "local"), default="bedrock")
    ap.add_argument("--steps", nargs="+", choices=STEPS, default=list(STEPS))
    ap.add_argument("--effort", choices=("low", "medium", "high", "xhigh", "max"), default="medium")
    ap.add_argument("--model", default=PER_CLICK, help=f"every step's model (default {PER_CLICK})")
    ap.add_argument("--document", type=Path, default=None, help="a PDF or text file for the read step")
    return ap


def room(step: str) -> float:
    """The seconds a step may take inside one request: a per-click call min(CALL_MAX_S, ROOM_S less the submit's reserve);
    a plan, Skye, the edit planner and the reader 45 s (nothing is submitted after them)."""
    if step in ("shot_list", "write", "edit_plan", "read"):
        return LONG_CALL_MAX_S.get("shot_list", 45.0)
    return min(CALL_MAX_S, ROOM_S - SUBMIT_RESERVE_S)


def dex_step(d: Director, step: str) -> dict:
    from eval.director_eval import job_input, load, seen
    data = load()
    case = next(c for c in data["cases"] if c["id"] == DEX_CASES[step])
    sheet = load_sheets().get(case.get("provider") or "")
    if sheet is not None and case.get("model"):
        from providers.types import effective_sheet
        sheet = effective_sheet(sheet, case["op"], case["model"])
    if sheet is not None:
        d.sheets = {**d.sheets, case["provider"]: sheet}
    images, labels = seen(case, data)
    res = d.run(case["op"], job_input(case, data), case.get("provider"), job_id=f"try_{step}", images=images,
                pictures=labels, auto_models=case.get("auto"), clip_model=case.get("clipModel"))
    return {"usage": res.usage, "rationale": res.output.get("rationale"), "pictures": len(images or [])}


def write_step(director: ClaudeDirector, effort: str) -> dict:
    import writer
    from eval.skye_eval import request
    case = json.loads((RELAY / "eval" / "skye_cases.json").read_text())["cases"][0]
    out = call_with(writer.make(director).write, {"op": "write", "jobId": "try_write", "input": {"write": request(case, "draft")}},
                    effort=effort)
    return {"usage": out.get("_usage"), "writes": len(out.get("writes") or [])}


def edit_plan_step(director: ClaudeDirector, effort: str) -> dict:
    import editplan
    from eval.director_eval import job_input, load
    case = next(c for c in load()["cases"] if c["id"] == DEX_CASES["region_edit"])
    inp = job_input(case, load())
    req = {"op": "region_edit", "jobId": "try_plan", "input": {"image": inp["image"], "editPlan": {"step": "plan", "masks": [
        {"n": 1, "mask": inp["mask"], "region": inp["region"], "text": "a glass of orange juice"},
        {"n": 2, "mask": inp["mask"], "region": inp["region"], "remove": True}]}}}
    planner = editplan.make(director)
    out = call_with(planner.plan, req, None, models={"whole": ["gemini_image3_pro"], "masked": ["ideogram_4_5"]}, effort=effort)
    return {"usage": out.get("_usage"), "planner": getattr(planner, "model", "?"), "mode": (out.get("editPlan") or {}).get("mode")}


def read_step(director: ClaudeDirector, effort: str, path: Path | None) -> dict:
    import docread
    if path is None:
        return {"skipped": "no --document"}
    mime = "application/pdf" if path.suffix.lower() == ".pdf" else "text/plain"
    req = {"op": "read", "jobId": "try_read", "input": {"document": {"asset": {"sha256": "sha256:" + "0" * 64, "url": "file:try", "mime": mime},
                                                                     "fileName": path.name}}}
    reader = docread.make(director)
    out = call_with(reader.read, req, lambda _url: path.read_bytes(), effort=effort)
    return {"usage": out.get("_usage"), "reader": getattr(reader, "model", "?"), "pages": (out.get("excerpt") or {}).get("pages")}


def main(argv=None) -> None:
    args = parser().parse_args(argv)
    if not args.go:
        print("Would time, one call each on", args.model, "at effort", args.effort, "on the", args.wire, "wire:")
        for step in args.steps:
            print(f"  {step:12} room {room(step):.0f} s")
        print("Nothing was called. Add --go to make the calls (paid).")
        return
    from size_plan_try import make_port
    port = make_port(args.wire, TIMEOUT_S)
    d = Director(port, PROMPTS, load_sheets(), per_click_model=args.model, shot_list_model=args.model)
    d.efforts = {s: args.effort for s in STEPS}
    director = ClaudeDirector(d)
    over = []
    for step in args.steps:
        t0 = time.monotonic()
        try:
            if step in DEX_CASES:
                got = dex_step(d, step)
            elif step == "write":
                got = write_step(director, args.effort)
            elif step == "edit_plan":
                got = edit_plan_step(director, args.effort)
            else:
                got = read_step(director, args.effort, args.document)
            error = None
        except Exception as e:  # a step that fails is reported, and the rest still run
            got, error = {}, f"{type(e).__name__}: {e}"
        seconds = time.monotonic() - t0
        late = seconds > room(step)
        over += [step] if late else []
        print(f"{step:12} {seconds:6.1f} s  room {room(step):4.0f} s  {'PAST ITS ROOM' if late else 'ok':13}"
              f"  {error or json.dumps(got, default=str)[:200]}", flush=True)
    if over:
        print("Past their room:", ", ".join(over), "- set config.json director.efforts.<step> to low, then try again.")


if __name__ == "__main__":
    main()
