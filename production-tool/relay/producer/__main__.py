"""python -m producer run set <folder> --set <plan.json> --sources <dir> --usd <cap> [--minutes 45] [--turns 120] [--calls 400]
                                       start a set run (Claude on Bedrock, eu.anthropic.* only, AWS_PROFILE=napkin)
python -m producer run set <folder>    carry it on: after an answer, a stop, a crash or a limit
python -m producer answer <folder> <key> --yes|--no [--text WORDS] [--by NAME]
                                       answer what the run waits for (show gives the key)
python -m producer show <folder>       what happened, in plain words, and what it cost
python -m producer stop <folder>       ask a working run to stop
python -m producer serve <prefix>      the run task: work the run at tenants/<tenant>/runs/<run> in S3 (BUCKET)
python -m producer serve --self-test   the run task with no model: the engine, S3 and the record, end to end"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

from .record import Record, answer
from .show import lines


def _parser() -> argparse.ArgumentParser:
    ap = argparse.ArgumentParser(prog="python -m producer", description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    run = sub.add_parser("run")
    run.add_argument("kind", choices=("set",))
    run.add_argument("folder", type=Path)
    run.add_argument("--set", dest="plan", type=Path, help="the set-plan JSON it starts from (a new run)")
    run.add_argument("--sources", type=Path, help="a folder of made-up files: .txt .md .csv .json and pictures (a new run)")
    run.add_argument("--usd", type=float, help="the hard cap in USD, held before each call")
    run.add_argument("--minutes", type=float, help="worked minutes (waiting for a person does not count); default 45")
    run.add_argument("--turns", type=int, help="answers of the model; default 120")
    run.add_argument("--calls", type=int, help="tool calls; default 400")
    run.add_argument("--margin", type=float, default=None, help="prices raised by this much over the list price; default 0.10")
    a = sub.add_parser("answer")
    a.add_argument("folder", type=Path)
    a.add_argument("key")
    yes = a.add_mutually_exclusive_group()
    yes.add_argument("--yes", action="store_true")
    yes.add_argument("--no", action="store_true")
    a.add_argument("--text", default="")
    a.add_argument("--by", default="the owner")
    for name in ("show", "stop"):
        sub.add_parser(name).add_argument("folder", type=Path)
    srv = sub.add_parser("serve")
    srv.add_argument("prefix", nargs="?")
    srv.add_argument("--self-test", action="store_true")
    return ap


def _limits(args, new: bool) -> dict:
    given = {"usd": args.usd, "seconds": args.minutes and args.minutes * 60, "turns": args.turns, "calls": args.calls}
    given = {k: v for k, v in given.items() if v}
    if new and "usd" in given:
        return {"seconds": 45 * 60, "turns": 120, "calls": 400, **given}
    return given


def main(argv: list[str], **run_kw) -> int:
    args = _parser().parse_args(argv)
    if args.cmd == "serve":
        from .serve import main as serve
        return serve(args.prefix, args.self_test, **run_kw)
    has_run = (args.folder / "record.jsonl").exists()
    if args.cmd == "run":
        from .set.run import run_set
        new = not (args.folder / "run.json").exists()
        plan = json.loads(args.plan.read_text()) if args.plan else None
        out, result = run_set(args.folder, plan=plan, sources=args.sources, limits=_limits(args, new), margin=args.margin, **run_kw)
        print(f"{out.status}{f' at {out.step}' if out.step else ''}: {out.says} (${out.usd:.4f} so far)")
        for m in out.missing:
            print(f"  missing: {m['what']}")
        if out.question:
            print(f"  waiting for: {out.question['key']}  (python -m producer show {args.folder}, then answer)")
        if result is not None:
            print(f"  result: {args.folder / 'result.json'}")
        return 0 if out.status in ("done", "waiting") else 1
    if not has_run:
        print("There is no run in that folder.")
        return 1
    if args.cmd == "show":
        print("\n".join(lines(args.folder)))
    elif args.cmd == "stop":
        Record(args.folder, write=False).ask_stop()
        print("Asked it to stop.")
    else:
        q = Record(args.folder, write=False).get("question", args.key)
        if q is None:
            print("The run is not waiting for that.")
            return 1
        approve = q["what"] == "approve"
        if approve and not (args.yes or args.no):
            print("Say --yes or --no to what was shown.")
            return 1
        try:
            answer(args.folder, args.key, by=args.by, yes=(args.yes if approve else None), text=args.text,
                   shown=q["digest"] if approve else None)
        except ValueError as e:
            print(e)
            return 1
        print("Answered. Carry on with: python -m producer run set", args.folder)
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
