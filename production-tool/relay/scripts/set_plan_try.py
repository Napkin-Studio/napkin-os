"""Try the Set agent locally (features/set-plan-relay.clan): the relay's real planner (setplan.SetPlanner, the bundled
prompt and the kit) on a brief or a set, one Claude call per step, as the browser sends them.

    cd production-tool/relay
    uv run python scripts/set_plan_try.py --brief "A food festival for 5,000 on a 120 x 80 m car park"
    uv run python scripts/set_plan_try.py --brief "..." --site 120x80 --steps site units people
    uv run python scripts/set_plan_try.py --plan my-set.json --ask "Widen the food court's lanes to 4 m"
    uv run python scripts/set_plan_try.py --case fix_fire_lane          # a case of eval/set_plan_cases.json
    uv run python scripts/set_plan_try.py --steps site units --wire local

It prints, per step: the model and effort it ran on, the time against the room (ROOM_S less SETTLE_S), the tokens and
what the call cost (agent_cost.py), what the proposal adds, changes and removes with each why, what settle() left out,
and the words. Between layout steps it merges what was added into the set so the next step builds on it (a plain merge
for this script only: the relay never applies or compiles a proposal; the engine does, in the browser). --out writes
the final set and every step's answer as JSON for the engine to build.

What costs money: every step is one Claude call (a few cents at Opus 5.5 medium; see the printed cost). --wire bedrock
(the default) bills the napkin AWS account through the `napkin` profile (aws sso login --profile napkin), the relay's own
wire; --wire local runs on your own Claude Code login through scripts/model-local. --model and --effort override the
step's own (setplan.route); --room-s gives a slow call more room to see how long it really takes.
"""

from __future__ import annotations

import argparse
import copy
import json
import os
import subprocess
import sys
import time
from pathlib import Path
from types import SimpleNamespace

RELAY = Path(__file__).resolve().parents[1]
if str(RELAY) not in sys.path:
    sys.path.insert(0, str(RELAY))

import agent_cost  # noqa: E402
import setplan  # noqa: E402

REPO = RELAY.parents[1]
TIMEOUT_S = 180.0


def parser() -> argparse.ArgumentParser:
    ap = argparse.ArgumentParser(description="Run the Set agent on a brief or a set (one Claude call a step).")
    src = ap.add_mutually_exclusive_group()
    src.add_argument("--plan", type=Path, help="a set as JSON ({site, items}); default: an empty site")
    src.add_argument("--case", help="a case of eval/set_plan_cases.json (its set, step, words and issues)")
    ap.add_argument("--brief", default=None, help="the person's words for a layout")
    ap.add_argument("--ask", default=None, help="the person's words for a change")
    ap.add_argument("--issues", type=Path, default=None, help="the last compile's issues as JSON (a fix round)")
    ap.add_argument("--site", default="300x220", help="the site's w x d in metres for an empty set")
    ap.add_argument("--steps", nargs="+", choices=setplan.STEPS, default=None,
                    help="the steps to run in order (default: site units people for a brief, change for an ask)")
    ap.add_argument("--model", default=None, help="the model (default: the step's, setplan.route)")
    ap.add_argument("--effort", default=None, choices=setplan.EFFORTS, help="the effort (default: the step's)")
    ap.add_argument("--room-s", type=float, default=setplan.ROOM_S, help="each call's room (default: the Lambda's)")
    ap.add_argument("--wire", choices=("bedrock", "local"), default="bedrock")
    ap.add_argument("--out", type=Path, default=None, help="write the final set and each step's answer here")
    return ap


def make_port(wire: str, timeout: float = TIMEOUT_S):
    """The director's model port on the relay's wire: Bedrock through the napkin profile, or the local backend."""
    from director.model import ModelPort, build_wire
    if wire == "bedrock":
        os.environ.setdefault("AWS_PROFILE", "napkin")
        settings = SimpleNamespace(model_api="bedrock", model_bedrock_endpoint="runtime",
                                   model_region=os.environ.get("NAPKIN_MODEL_REGION") or "eu-west-1",
                                   model_base_url=None, model_api_key=None, model_extra_body=None)
    else:
        tool = REPO / "scripts" / "model-local"
        subprocess.run([str(tool), "start"], check=True)
        env = json.loads(subprocess.run([str(tool), "env", "--json"], check=True, capture_output=True, text=True).stdout)
        settings = SimpleNamespace(model_api="anthropic", model_bedrock_endpoint="runtime", model_region=None,
                                   model_base_url=env["NAPKIN_MODEL_BASE_URL"], model_api_key=env["NAPKIN_MODEL_API_KEY"],
                                   model_extra_body=None)
    return ModelPort(build_wire(settings), setplan.PLAN_MODEL, timeout=timeout)


def start(args) -> tuple[dict, list[str], str | None, list]:
    """The set to start from, the steps, the words and the issues."""
    if args.case:
        from eval import set_plan_eval as ev
        case = next((c for c in ev.load()["cases"] if c["id"] == args.case), None)
        if case is None:
            raise SystemExit(f"no case {args.case!r} in eval/set_plan_cases.json")
        return ev.plan_for(case), [case["step"]], case.get("words"), case.get("issues") or []
    if args.plan:
        plan = json.loads(args.plan.read_text())
    else:
        w, d = (float(x) for x in args.site.lower().split("x"))
        plan = {"site": {"w": w, "d": d}, "items": {}}
    plan.setdefault("items", {})
    issues = json.loads(args.issues.read_text()) if args.issues else []
    words = args.ask or args.brief
    steps = args.steps or (["change"] if args.ask or issues else list(setplan.LAYOUT_STEPS))
    return plan, steps, words, issues


def merge(plan: dict, proposal: dict) -> dict:
    """The proposal merged into the set, for the next step to read (this script only; the engine applies for real)."""
    out = copy.deepcopy(plan)
    items = out.setdefault("items", {})
    for iid, ch in proposal.get("set", {}).items():
        items[iid] = {**items[iid], **ch}
    for iid in proposal.get("remove", []):
        items.pop(iid, None)
    n = len(items)
    for a in proposal.get("add", []):
        items[a["id"]] = {"rank": f"a{n:04d}", **{k: v for k, v in a.items() if k != "id"}}
        n += 1
    out["version"] = int(out.get("version") or 0) + 1
    return out


def report(step: str, out: dict, secs: float, model: str, effort: str | None) -> list[str]:
    p = out["proposal"]
    usage = out.get("_usage") or {}
    usd = agent_cost.usd(usage, model)
    room = setplan.ROOM_S - setplan.SETTLE_S
    lines = [f"== {step}: {model} at {effort or '-'}, {secs:.1f} s ({'inside' if secs <= room else 'PAST'} the {room:.0f} s room), "
             f"{usage.get('input_tokens', 0)} in / {usage.get('output_tokens', 0)} out, ${usd:.4f}"]
    why = p.get("why") or {}
    for a in p["add"]:
        lines.append(f"  + {a['id']} ({a['kind']}){': ' + why[a['id']] if a['id'] in why else ''}")
    for iid, ch in p["set"].items():
        lines.append(f"  ~ {iid}: {', '.join(f'{k}={json.dumps(v)[:40]}' for k, v in ch.items())}"
                     f"{' (' + why[iid] + ')' if iid in why else ''}")
    for iid in p["remove"]:
        lines.append(f"  - {iid}{': ' + why[iid] if iid in why else ''}")
    for d in out.get("dropped") or []:
        lines.append(f"  ! left out: {d}")
    lines.append(f"  words: {out['words']}")
    return lines


def main(argv=None, port=None, clock=time.monotonic) -> dict:
    args = parser().parse_args(argv)
    plan, steps, words, issues = start(args)
    port = port or make_port(args.wire)
    planner = setplan.SetPlanner(port, model=args.model, effort=args.effort, fix_effort=args.effort)
    answers = []
    for i, step in enumerate(steps):
        sp = {"step": step, "base_version": int(plan.get("version") or 0), "plan": plan}
        if words:
            sp["words"] = words
        if issues and i == 0:
            sp["issues"] = issues
        req = {"jobId": f"try-{step}", "input": {"setPlan": sp}}
        t0 = clock()
        out = planner.plan(req, room_s=args.room_s)
        secs = clock() - t0
        print("\n".join(report(step, out, secs, out["_model"], out.get("_effort"))), flush=True)
        answers.append({"step": step, "secs": round(secs, 2), **{k: v for k, v in out.items() if not k.startswith("_")},
                        "usage": out.get("_usage"), "model": out["_model"], "effort": out.get("_effort")})
        plan = merge(plan, out["proposal"])
    total = sum(agent_cost.usd(a["usage"], a["model"]) for a in answers)
    print(f"== {len(answers)} call(s), ${total:.4f} in all; the set now has {len(plan['items'])} items")
    result = {"plan": plan, "answers": answers}
    if args.out:
        args.out.write_text(json.dumps(result, indent=1, ensure_ascii=False) + "\n")
    return result


if __name__ == "__main__":
    main()
