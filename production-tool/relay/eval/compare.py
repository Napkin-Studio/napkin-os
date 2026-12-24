"""Compare models on every job Claude does in Napkin OS: the same made-up tasks through each arm, one thing changed at a
time (features/model-compare.clan).

  scripts/compare-models                      the usual check, on your own Claude login (see its header)

or by hand, on whatever wire the environment names:

  uv run python -m eval.compare run --out DIR --suite deck --arm today --arm sonnet-5.6@low --reps 3
  uv run python -m eval.compare report DIR    the tables; `page DIR` writes DIR/index.html, answers side by side

A suite is one tool. Three have cases and rule checks of their own (director, size_plan, picture_check); the others replay
the requests eval/collect.py gathered (eval/system.py) and are checked for a finished answer of the right shape.

An arm is `today` (for each job, the model and effort the app uses now) or MODEL[@EFFORT][:PROMPT]: a name in models.json or
a full model id, how hard it thinks (medium when unset), and a bundled prompt version (a suite with prompts of its own,
named with --suite). The first arm is the baseline the others are held against. A run calls the model: a person starts it,
never CI. DIR holds runs.jsonl, one line per task, arm and repeat, with the output, and judged.jsonl; run it again and only
what is missing is asked.

What the report says, per arm:
- rules: the share of answers that pass every check in code.
- usable: the share the blind judge (eval/judge.py) would use as they are: they follow the task, make nothing up and need no
  more than a trivial fix.
- against the baseline: per task +1 when the judge puts the arm's answer above the baseline's, -1 below, 0 level; the mean in
  points with a 95% range from resampling the tasks. A range that holds zero is "no clear difference". Unjudged, the
  difference in `rules`.
- cost: the tokens each call reported at the list price in models.json, with nothing read from a cache, so the order the arms
  ran in changes nothing. An unpriced model shows none. The judge's own cost is apart.
- time: from asking to the answer, retries of an invalid answer included. On scripts/model-local it holds the CLI's own
  start, so compare arms with it, not with the app.
- not scored: a call that never reached an answer (a timeout, a rate limit) is no mark against the model.
"""

from __future__ import annotations

import argparse
import json
import random
import re
import statistics
import sys
import threading
import time
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor, as_completed
from dataclasses import dataclass
from pathlib import Path
from typing import Callable

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))

from director.model import ModelError  # noqa: E402

# One line per model: its short name, its id and Anthropic's list price in US dollars per million tokens (read 2026-12-23;
# Haiku 5.5's is for prompts up to 100K tokens, and Bedrock sets its own). `add` writes a new one.
MODELS_FILE = HERE / "models.json"
_KNOWN = json.loads(MODELS_FILE.read_text())
MODELS = {name: m["id"] for name, m in _KNOWN.items()}
PRICES = {m["id"]: (m["input"], m["output"]) for m in _KNOWN.values()}
ASK_ABOVE = 150  # answers: a bigger run starts only on a yes
FEWEST = 8       # tasks: fewer than this never make a verdict
JUDGE = "fable-5.2"  # the strongest, and in no usual line-up, so it seldom marks its own work
EFFORTS = ("low", "medium", "high", "xhigh", "max")
# A call that ended this way says nothing about the model's answer.
MODEL_KINDS = {"truncated", "refusal", "invalid_output", "unsupported"}


@dataclass(frozen=True)
class Arm:
    name: str
    model: str
    effort: str | None
    prompt: str | None

    @classmethod
    def parse(cls, text: str) -> "Arm":
        if text == "today":
            return cls("today", "", None, None)
        head, _, prompt = text.partition(":")
        model, _, effort = head.partition("@")
        effort = effort or "medium"
        if effort not in EFFORTS:
            raise ValueError(f"{text}: effort must be one of {', '.join(EFFORTS)}")
        if model not in MODELS and not model.startswith("claude-"):
            raise ValueError(f"{text}: model must be one of {', '.join(MODELS)} or a claude- id")
        return cls(f"{model}@{effort}" + (f":{prompt}" if prompt else ""), MODELS.get(model, model), effort, prompt or None)


@dataclass(frozen=True)
class Suite:
    """answer(case, prompt version, wire, model) -> the suite's own output; score(case, output) -> {check: passed}."""
    cases: list[dict]
    prompt: str
    answer: Callable[..., dict]
    score: Callable[[dict, dict], dict]
    group: Callable[[dict], str]
    today: Callable[[dict], tuple[str, str | None]] = lambda case: ("claude-opus-5-5", "medium")   # director.claude.PER_CLICK
    wire: Callable = lambda wire: wire
    spare: Callable[[dict], bool] = lambda case: False


def _director() -> Suite:
    from director.claude import PROMPT_VERSION
    from eval import director_eval as d
    data = d.load()
    cases = [c for c in data["cases"] if not c.get("refused")]  # a refused case never calls the model
    return Suite(cases, PROMPT_VERSION, lambda c, v, w, m: d.answer(c, data, v, w, m), d.score, lambda c: c["op"])


def _size_plan() -> Suite:
    import sizeplan
    from eval import size_plan_eval as s
    return Suite(s.load()["cases"], sizeplan.PROMPT_VERSION, s.answer, s.score, lambda c: c["sizes"][0]["channel"])


def _picture_check() -> Suite:
    import picturecheck
    from eval import picture_check_eval as p
    return Suite(p.load()["cases"], picturecheck.PROMPT_VERSION, p.answer, p.score, lambda c: c["kind"])


def _system(tool: str) -> Suite:
    from eval import system
    return Suite(system.load(tool), "", system.answer, system.score, lambda c: c["job"],
                 lambda c: (c["today"]["model"], c["today"]["effort"]), system.Plain, system.spare)


OWN = {"director": _director, "size_plan": _size_plan, "picture_check": _picture_check}


def suites() -> dict[str, Callable[[], Suite]]:
    """Every tool there are tasks for."""
    from eval import system
    return {**{t: (lambda t=t: _system(t)) for t in system.tools()}, **OWN}


class Meter:
    """The wire with the arm's effort on every call, keeping what each call took."""

    def __init__(self, wire, effort: str | None):
        self.wire, self.api, self.effort, self.calls, self.request = wire, wire.api, effort, [], None

    def send(self, **kw):
        t0 = time.monotonic()
        call = {"input": 0, "output": 0, "stop": None}
        self.calls.append(call)
        if self.request is None and kw.get("turns"):  # what the judge is shown
            self.request = {"system": kw.get("system") or "", "user": kw["turns"][0]["text"], "images": kw["turns"][0].get("images") or []}
        try:
            reply = self.wire.send(**{**kw, "effort": self.effort})
        except ModelError as e:
            call.update(stop=e.kind, error=str(e)[:300])
            raise
        finally:
            call["secs"] = round(time.monotonic() - t0, 2)
        call.update(stop=reply.stop, reply=reply.text)
        if reply.usage:
            call.update(input=reply.usage[0], output=reply.usage[1])
        return reply


def one(name: str, suite: Suite, arm: Arm, case: dict, rep: int, wire) -> tuple[dict, dict | None]:
    """One task, once: its row for runs.jsonl, and the request as it was sent."""
    model, effort = suite.today(case) if arm.name == "today" else (arm.model, arm.effort)
    meter = Meter(suite.wire(wire), effort)
    out = suite.answer(case, arm.prompt or suite.prompt, meter, model)
    row = {"arm": arm.name, "model": model, "effort": effort, "prompt": arm.prompt or suite.prompt,
           "suite": name, "case": case["id"], "group": suite.group(case), "rep": rep, "calls": meter.calls,
           "secs": round(sum(c["secs"] for c in meter.calls), 2)}
    last = meter.calls[-1]["stop"] if meter.calls else "not_called"
    if last not in MODEL_KINDS | {"ok", "invalid"}:
        return {**row, "unscored": meter.calls[-1].get("error", last) if meter.calls else last}, None
    return {**row, "checks": {k: bool(v) for k, v in suite.score(case, out).items()}, "error": out.get("error")}, meter.request


def key(row: dict) -> tuple:
    return row["arm"], row["suite"], row["case"], row["rep"]


def read(out: Path) -> list[dict]:
    """The rows kept so far: the last one of each task, arm and repeat."""
    p = out / "runs.jsonl"
    rows = [json.loads(line) for line in p.read_text().splitlines() if line.strip()] if p.exists() else []
    return list({key(r): r for r in rows}.values())


def order(out: Path) -> list[str]:
    """The arms in the order they were first asked for: answers land in any order, and the first arm is the baseline."""
    p = out / "arms.json"
    return json.loads(p.read_text()) if p.exists() else []


def quick(cases: list[dict], group: Callable[[dict], str], each: int = 1) -> list[dict]:
    """The first task of every kind: the same one each time, so one quick check compares with the next."""
    seen: dict[str, int] = defaultdict(int)
    kept = []
    for c in cases:
        seen[group(c)] += 1
        if seen[group(c)] <= each:
            kept.append(c)
    return kept


def plan(suites: dict[str, Suite], arms: list[Arm], reps: int, out: Path, only: list[str] | None = None, fast: bool = False) -> list[tuple]:
    """What is still to ask. Arm by arm within each task, so a slow hour falls on every arm alike."""
    if len(suites) > 1 and any(a.prompt for a in arms):
        raise SystemExit("a prompt version belongs to one suite: name it with --suite")
    tasks = [(n, s, c) for n, s in suites.items() for c in (quick([c for c in s.cases if not s.spare(c)], s.group) if fast else s.cases) if not only or c["id"] in only]
    missing = set(only or []) - {c["id"] for _, _, c in tasks}
    if missing:
        raise SystemExit(f"no such task: {', '.join(sorted(missing))}")
    done = {key(r) for r in read(out) if "checks" in r}
    return [(n, s, a, c, r) for r in range(1, reps + 1) for n, s, c in tasks for a in arms if (a.name, n, c["id"], r) not in done]


def guess(todo: list[tuple]) -> float:
    """About what the run is worth at list price, from the size of each request and 1,500 tokens out."""
    def tokens(s, c):
        return (len(c["system"]) + len(c["user"]) + len(json.dumps(c["schema"] or ""))) / 3.5 if "system" in c else 16_000
    return sum((tokens(s, c) * p[0] + 1_500 * p[1]) / 1e6 for _, s, a, c, _ in todo
               if (p := PRICES.get(s.today(c)[0] if a.name == "today" else a.model)))


def run(todo: list[tuple], arms: list[Arm], out: Path, wire, workers: int = 6) -> None:
    out.mkdir(parents=True, exist_ok=True)
    known = order(out)
    (out / "arms.json").write_text(json.dumps(known + [a.name for a in arms if a.name not in known]) + "\n")
    lock = threading.Lock()
    with (out / "runs.jsonl").open("a") as f, ThreadPoolExecutor(workers) as pool:
        for n, fut in enumerate(as_completed([pool.submit(one, *t, wire) for t in todo]), 1):
            row, request = fut.result()
            if request:
                p = out / "requests" / row["suite"] / f"{row['case']}.json"
                p.parent.mkdir(parents=True, exist_ok=True)
                p.write_text(json.dumps(request, ensure_ascii=False))
            with lock:
                f.write(json.dumps(row, ensure_ascii=False) + "\n")
                f.flush()
            bad = [k for k, v in row.get("checks", {}).items() if not v]
            print(f"{n}/{len(todo)} {row['arm']} {row['suite']}/{row['case']} #{row['rep']} {row['secs']}s",
                  row.get("unscored") and f"NOT SCORED {row['unscored']}" or (f"missed {', '.join(bad)}" if bad else "right"), flush=True)


def verdicts(out: Path) -> dict[tuple, dict]:
    """(suite, task, repeat) -> the judge's line."""
    p = out / "judged.jsonl"
    rows = [json.loads(line) for line in p.read_text().splitlines() if line.strip()] if p.exists() else []
    return {(r["suite"], r["case"], r["rep"]): r for r in rows}


def judge_all(out: Path, wire, model: str, workers: int = 6) -> None:
    """The judge over every task two arms or more answered and whose answers it has not seen."""
    from eval.judge import judge
    done, tasks = verdicts(out), defaultdict(dict)
    for r in read(out):
        if "checks" in r:
            tasks[r["suite"], r["case"], r["rep"]][r["arm"]] = (r["calls"][-1].get("reply") if r["calls"] else None) or "(no answer)"
    todo = {t: a for t, a in tasks.items() if len(a) > 1 and set(done.get(t, {}).get("arms", {})) != set(a)}

    def look(t, answers):
        kept = out / "requests" / t[0] / f"{t[1]}.json"
        if not kept.exists():
            return f"{'/'.join(map(str, t))}: not judged, its request was not kept"
        request = json.loads(kept.read_text())
        for last in (False, True):
            try:
                return {"suite": t[0], "case": t[1], "rep": t[2], "judge": model, **judge(wire, model, "/".join(map(str, t)), request, answers)}
            except (ModelError, ValueError) as e:
                if last:
                    return f"{'/'.join(map(str, t))}: not judged, {str(e)[:200]}"

    with (out / "judged.jsonl").open("a") as f, ThreadPoolExecutor(workers) as pool:
        for n, fut in enumerate(as_completed([pool.submit(look, t, a) for t, a in todo.items()]), 1):
            got = fut.result()
            if isinstance(got, str):
                print(got, flush=True)
                continue
            f.write(json.dumps(got, ensure_ascii=False) + "\n")
            f.flush()
            if n % 10 == 0 or n == len(todo):
                print(f"judged {n}/{len(todo)}", flush=True)


def cost(row: dict) -> float | None:
    price = PRICES.get(row["model"])
    return None if price is None else sum(c["input"] * price[0] + c["output"] * price[1] for c in row["calls"]) / 1e6


def _by_case(rows: list[dict]) -> dict[str, float]:
    """task -> the share of its repeats that were right."""
    got = defaultdict(list)
    for r in rows:
        got[f"{r['suite']}/{r['case']}"].append(all(r["checks"].values()))
    return {c: sum(v) / len(v) for c, v in got.items()}


def spread(gaps: list[float], draws: int = 4000) -> dict | None:
    """The mean of per-task gaps, in points, with a 95% range over resampled tasks."""
    if not gaps:
        return None
    rng = random.Random(0)
    means = sorted(statistics.fmean(rng.choices(gaps, k=len(gaps))) for _ in range(draws))
    low, high = means[int(draws * 0.025)], means[int(draws * 0.975) - 1]
    said = "better" if low > 0 else "worse" if high < 0 else "no clear difference"
    return {"points": round(100 * statistics.fmean(gaps), 1), "low": round(100 * low, 1), "high": round(100 * high, 1),
            "tasks": len(gaps), "said": said if len(gaps) >= FEWEST else "too few tasks to say"}


def difference(rows: list[dict], base: list[dict]) -> dict | None:
    """The arm's share right less the baseline's, on the tasks both answered."""
    a, b = _by_case(rows), _by_case(base)
    return spread([a[c] - b[c] for c in sorted(a.keys() & b.keys())])


def preferred(judged: dict[tuple, dict], arm: str, base: str) -> dict | None:
    """The judge's order: +1 for each task the arm's answer is placed above the baseline's, -1 below, 0 level."""
    got = defaultdict(list)
    for (suite, case, _), v in sorted(judged.items()):
        if arm in v["arms"] and base in v["arms"]:
            a, b = v["arms"][arm]["place"], v["arms"][base]["place"]
            got[suite, case].append((a < b) - (a > b))
    return spread([statistics.fmean(g) for g in got.values()])


def usable(v: dict) -> bool:
    return v["usable"] and v["follows"] and not v["made_up"]


def _entry(rows: list[dict], judged: dict[tuple, dict], name: str) -> dict:
    scored = [r for r in rows if "checks" in r]
    entry = {"arm": name, "answers": len(scored), "unscored": len(rows) - len(scored)}
    if not scored:
        return entry
    costs, missed = [cost(r) for r in scored], defaultdict(int)
    for r in scored:
        for k, v in r["checks"].items():
            missed[k] += not v
    seen = [v["arms"][name] for v in judged.values() if name in v["arms"]]
    entry.update(right=round(100 * statistics.fmean(_by_case(scored).values()), 1),
                 usd_per_100=None if None in costs else round(100 * statistics.fmean(costs), 2),
                 secs=round(statistics.median(r["secs"] for r in scored), 1), slowest=max(r["secs"] for r in scored),
                 second_tries=sum(len(r["calls"]) > 1 for r in scored), missed={k: n for k, n in sorted(missed.items(), key=lambda x: -x[1]) if n})
    if seen:
        entry.update(judged=len(seen), usable=round(100 * sum(map(usable, seen)) / len(seen), 1),
                     best=round(100 * sum(v["place"] == 1 for v in seen) / len(seen), 1), made_up=sum(v["made_up"] for v in seen))
    return entry


def summary(rows: list[dict], names: list[str], judged: dict[tuple, dict] | None = None) -> list[dict]:
    """One entry per arm, in the order asked for; the first is the baseline."""
    judged = judged or {}
    out = []
    for name in names:
        entry = _entry([r for r in rows if r["arm"] == name], judged, name)
        if "right" in entry and name != names[0]:
            entry["against"] = preferred(judged, name, names[0]) if judged else \
                difference([r for r in rows if r["arm"] == name and "checks" in r], [r for r in rows if r["arm"] == names[0] and "checks" in r])
        out.append(entry)
    return out


def by_tool(rows: list[dict], names: list[str], judged: dict[tuple, dict] | None = None) -> dict[str, list[dict]]:
    judged = judged or {}
    return {s: summary([r for r in rows if r["suite"] == s], names, {k: v for k, v in judged.items() if k[0] == s})
            for s in sorted({r["suite"] for r in rows})}


def text(entries: list[dict]) -> str:
    lines = [f"{'':20}{'usable':>8}{'rules':>7}{'$/100':>8}{'secs':>7}{'slowest':>9}{'answers':>9}{'unscored':>10}  against {entries[0]['arm']}"]
    for e in entries:
        if "right" not in e:
            lines.append(f"{e['arm']:20}{'no answer scored':>39}{e['answers']:>9}{e['unscored']:>10}")
            continue
        d = e.get("against")
        usd = "-" if e["usd_per_100"] is None else f"{e['usd_per_100']:.2f}"
        use = f"{e['usable']:.0f}%" if "usable" in e else "-"
        lines.append(f"{e['arm']:20}{use:>8}{e['right']:>6.0f}%{usd:>8}{e['secs']:>7}{e['slowest']:>9}{e['answers']:>9}{e['unscored']:>10}  "
                     + (f"{d['points']:+.0f} points ({d['low']:+.0f} to {d['high']:+.0f}): {d['said']}" if d else ""))
    return "\n".join(lines)


def report(out: Path) -> str:
    rows, names, judged = read(out), order(out), verdicts(out)
    parts = ["ALL TOOLS\n" + text(summary(rows, names, judged))]
    tools = by_tool(rows, names, judged)
    if len(tools) > 1:
        parts += [f"{t}\n{text(e)}" for t, e in tools.items()]
    if judged:
        spent = sum(v["input"] * p[0] + v["output"] * p[1] for v in judged.values() if (p := PRICES.get(v["judge"]))) / 1e6
        parts.append(f"The judge ({next(iter(judged.values()))['judge']}) read {len(judged)} tasks, worth ${spent:.2f} at list price. "
                     "Check its picks against your own before trusting it.")
    return "\n\n".join(parts)


def add(path: Path, name: str, model_id: str, price_in: float, price_out: float) -> None:
    """A model's line in the list, new or replaced."""
    if not re.fullmatch(r"[a-z0-9][a-z0-9.-]*", name) or not re.fullmatch(r"claude-[a-z0-9-]+", model_id):
        raise SystemExit("a model is a short name (opus-6) and its Anthropic id (claude-opus-6)")
    known = {**json.loads(path.read_text()), name: {"id": model_id, "input": price_in, "output": price_out}}
    path.write_text("{\n" + ",\n".join(f"  {json.dumps(k)}: {json.dumps(v)}" for k, v in known.items()) + "\n}\n")


def served_otherwise(out: Path) -> int:
    """Calls the local runner's log says another model answered (a fallback): they would be scored as the arm's own."""
    p = out / "local" / "metrics.jsonl"
    rows = [json.loads(line) for line in p.read_text().splitlines()] if p.exists() else []
    return sum(1 for r in rows if r.get("by_model") and not any(m.startswith(r["alias"]) for m in r["by_model"]))


def main(argv=None) -> None:
    known = suites()
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)
    go = sub.add_parser("run")
    go.add_argument("--suite", action="append", choices=sorted(known), help="a tool, repeatable; all of them when unset")
    go.add_argument("--arm", action="append", required=True, type=Arm.parse, help="today or MODEL[@EFFORT][:PROMPT]; the first is the baseline")
    go.add_argument("--quick", action="store_true", help="one task of every kind")
    go.add_argument("--reps", type=int, default=1)
    go.add_argument("--case", action="append")
    go.add_argument("--workers", type=int, default=8)
    go.add_argument("--judge", default=JUDGE, choices=[*MODELS, "none"])
    go.add_argument("--yes", action="store_true", help=f"start a run of more than {ASK_ABOVE} answers without asking")
    go.add_argument("--out", type=Path, required=True)
    for name in ("report", "page"):
        sub.add_parser(name).add_argument("out", type=Path)
    new = sub.add_parser("add", help="put a model in the list")
    new.add_argument("name")
    new.add_argument("id")
    new.add_argument("input", type=float, help="US dollars per million tokens in")
    new.add_argument("output", type=float, help="and out")
    args = ap.parse_args(argv)
    if args.cmd == "add":
        add(MODELS_FILE, args.name, args.id, args.input, args.output)
        print(f"{args.name} is in the list. Compare it: scripts/compare-models --arm today --arm {args.name}")
        return
    if args.cmd == "run":
        todo = plan({n: known[n]() for n in args.suite or known}, args.arm, args.reps, args.out, args.case, args.quick)
        print(f"{len(todo)} answers to ask for, worth about ${guess(todo):.0f} at list price"
              + ("" if args.judge == "none" else f", then {args.judge} judges {len({(t[0], t[3]['id'], t[4]) for t in todo})} tasks"), flush=True)
        if len(todo) > ASK_ABOVE and not args.yes and not (sys.stdin.isatty() and input("Start? [y/N] ").strip().lower() in ("y", "yes")):
            raise SystemExit("Nothing was asked. Add --yes to start it.")
        from director.claude import build_wire, settings_from_env
        wire = build_wire(settings_from_env())
        run(todo, args.arm, args.out, wire, args.workers)
        if args.judge != "none":
            judge_all(args.out, wire, MODELS[args.judge], args.workers)
    if args.cmd == "page":
        from eval.compare_page import write
        print(write(args.out))
        return
    print(report(args.out))
    if n := served_otherwise(args.out):
        print(f"WARNING: another model answered {n} calls. Do not trust this comparison.")


if __name__ == "__main__":
    main()
