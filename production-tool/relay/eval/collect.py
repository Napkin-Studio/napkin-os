"""Collects the tasks eval/system.py replays: one or two real requests for every job Claude does, made up by the app's own
tests, so no model is called (features/model-compare.clan).

  python -m eval.collect tests             run the tests with the recorder on, and write the tasks
  python -m eval.collect bodies DIR TOOL   the requests a local run saved (MOCK_DUMP_REQUEST_BODIES_TO=DIR on
                                           scripts/model-local): how decks, whose tests hold no request, get theirs

Run a tool only on a made-up client: the tasks hold what it was given.
"""

from __future__ import annotations

import gzip
import json
import os
import re
import subprocess
import sys
import tempfile
from collections import defaultdict
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[2]
sys.path.insert(0, str(HERE.parent))

from eval.system import TASKS  # noqa: E402

EACH = 2            # tasks kept for a job
BIGGEST = 200_000   # characters of a request: past this it measures patience, not the job
OWN_SUITE = {"director", "size_plan", "picture_check"}  # jobs with cases and rule checks of their own
NO_EFFORT = {"claude-haiku-4-5"}  # it refuses the setting
BRAND = re.compile(r"^brand_")
RESEARCH = {"identify", "extract", "extract_facts", "extract_category_facts", "discover_players", "classify_category", "select",
            "synthesise", "report", "report_part", "rework_findings", "research_select", "write_dossier_cell", "ask_answer"}
SOUND = {"sound_plan", "sound_review", "readings"}
# How each deck stage's instructions begin (engine/deck): its requests carry no name.
DECK = {"You are the intake step": "intake", "You read a client's tender": "requirements", "You are the strategy lead": "storyline",
        "You judge insight candidates": "insight_judge", "You run a tissue session": "territories", "You judge three creative territories": "territory_judge",
        "You are the creative director": "idea", "You check a pitch deck": "headline_check", "You are the copy chief": "copy",
        "You are a skeptical buyer": "red_team", "You choose the graphic": "graphic_choice"}
_JOB = re.compile(r"\ATask: (\S+)")


def tool_of(tool: str, job: str) -> str:
    if tool == "brief":
        return "brand" if BRAND.match(job) else "research" if job in RESEARCH else "brief"
    return "sound" if job in SOUND else tool


def today(rec: dict, routes: dict) -> dict:
    """The model and effort the app uses for this job now."""
    if rec["tool"] in ("brief", "brand", "research"):
        from director.model_routes import ALIASES, BUILTIN_PURPOSES
        r = {**routes["default"], **BUILTIN_PURPOSES.get(rec["job"], {}), **routes["purposes"].get(rec["job"], {})}
        model = ALIASES[r["model"]]["anthropic"]
        return {"model": model, "effort": None if model in NO_EFFORT else r.get("effort")}
    m = re.search(r"claude-[a-z]+-\d+(?:-\d)?(?!\d)", rec.get("model") or "")
    model = m.group(0) if m else "claude-opus-5-5"
    return {"model": model, "effort": None if model in NO_EFFORT else rec.get("effort") or "medium"}


def choose(recs: list[dict]) -> dict[str, list[dict]]:
    """tool -> its tasks: the fullest requests of each job, no two from one test and no two alike."""
    routes = json.loads((REPO / "server" / "model-routes.example.json").read_text())
    jobs = defaultdict(list)
    for r in recs:
        if r["job"] not in OWN_SUITE and len(r["system"]) + len(r["user"]) <= BIGGEST:
            jobs[tool_of(r["tool"], r["job"]), r["job"]].append(r)
    out = defaultdict(list)
    for (tool, job), rs in sorted(jobs.items()):
        kept, tests, texts = [], set(), set()
        for r in sorted(rs, key=lambda r: (-len(r["user"]), r["user"])):
            test = r.get("test", "").split(" ")[0]
            if (test and test in tests) or r["user"] in texts:
                continue
            tests.add(test)
            texts.add(r["user"])
            kept.append(r)
            if len(kept) == EACH:
                break
        for n, r in enumerate(kept, 1):
            r = {**r, "tool": tool}
            out[tool].append({"tool": tool, "job": job, "id": f"{job}.{n}", "system": r["system"], "user": r["user"], "schema": r["schema"],
                              "max_tokens": r["max_tokens"], "images": r["images"], "today": today(r, routes)})
    return out


def write(tasks: dict[str, list[dict]]) -> None:
    TASKS.mkdir(parents=True, exist_ok=True)
    for tool, rows in tasks.items():
        with gzip.open(TASKS / f"{tool}.jsonl.gz", "wt", encoding="utf-8") as f:
            f.writelines(json.dumps(r, ensure_ascii=False) + "\n" for r in rows)
        print(f"{tool}: {len(rows)} tasks for {len({r['job'] for r in rows})} jobs")


PARTS = 4   # each suite's test files, dealt out and run side by side
ENGINE = ["uv", "run", "-q", "--no-project", "--python", "3.12", "--with", "pytest", "--with", "jsonschema", "--with", "pyyaml", "--with", "pillow", "python"]
# (folder, test files, not these, how python is started). Left out: tests of the ports themselves, whose requests are no
# job of the app's, and this tool's own.
SUITES = ((REPO / "server", "tests", "test_model", ["uv", "run", "python"]),
          (REPO / "production-tool" / "relay", "tests", ("test_model", "test_compare"), ["uv", "run", "python"]),
          (REPO / "engine", "territory/tests", "test_model", ENGINE))


def from_tests() -> list[dict]:
    """The recorder over the three test suites. A test the recorder upsets is no loss here (check.sh runs them clean); a
    suite that gives nothing is."""
    with tempfile.TemporaryDirectory() as keep:
        going = []
        for n, (folder, tests, skip, python) in enumerate(SUITES):
            (Path(keep) / str(n)).mkdir()
            env = {**os.environ, "COMPARE_KEEP": f"{keep}/{n}", "BRIEF_TESTS_OFFLINE": "1", "PYTHONPATH": f"{HERE}{os.pathsep}."}
            files = sorted(f"{tests}/{p.name}" for p in (folder / tests).glob("test_*.py") if not p.name.startswith(skip))
            going += [subprocess.Popen([*python, "-m", "pytest", "-p", "collect_plugin", "-q", "-p", "no:cacheprovider",
                                        "--continue-on-collection-errors", *files[i::PARTS]],
                                       cwd=folder, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL) for i in range(PARTS)]
        for p in going:
            p.wait()
        out = []
        for n, (folder, *_) in enumerate(SUITES):
            got = [json.loads(line) for f in sorted((Path(keep) / str(n)).glob("*.jsonl")) for line in f.read_text().splitlines()]
            if not got:
                raise SystemExit(f"No request came from {folder.relative_to(REPO)}'s tests, so nothing was written. Do they run?")
            out += got
        return out


def name_of(system: str, user: str) -> str:
    """A saved request's job: its own name, or the first words of its instructions."""
    if m := _JOB.match(user):
        return m.group(1)
    if job := next((j for start, j in DECK.items() if system.lstrip().startswith(start)), None):
        return job
    return "_".join(re.findall(r"[a-z]+", system.lower())[:7])


def from_bodies(folder: Path, tool: str) -> list[dict]:
    recs = []
    for p in sorted(folder.glob("*/request.body")):
        try:
            b = json.loads(p.read_bytes())
        except ValueError:
            continue
        if not isinstance(b, dict) or len(b.get("messages") or []) != 1:
            continue  # not a model call, or the second try of one
        content = b["messages"][0]["content"]
        parts = [{"type": "text", "text": content}] if isinstance(content, str) else content
        system = b.get("system") or ""
        system = system if isinstance(system, str) else "\n".join(s["text"] for s in system)
        user, config = "\n".join(x["text"] for x in parts if x["type"] == "text"), b.get("output_config") or {}
        recs.append({"tool": tool, "job": name_of(system, user), "system": system, "user": user, "schema": (config.get("format") or {}).get("schema"),
                     "images": [{k: x["source"][k] for k in ("media_type", "data")} for x in parts if x["type"] in ("image", "document")],
                     "max_tokens": b.get("max_tokens"), "model": b.get("model"), "effort": config.get("effort")})
    return recs


if __name__ == "__main__":
    if sys.argv[1:] == ["tests"]:
        write(choose(from_tests()))
    elif len(sys.argv) == 4 and sys.argv[1] == "bodies":
        write(choose(from_bodies(Path(sys.argv[2]), sys.argv[3])))
    else:
        raise SystemExit(__doc__)
