"""A set run from the command line (python -m producer run set ...): the files of a folder as the sources, a set-plan as
the set it starts from, Claude on Bedrock through the eu. route only. The run's settings are kept in its folder
(run.json), so `python -m producer run set <folder>` carries it on after an answer, a stop or a crash.

Made-up sources only: client material is never put through a trial (features/producer-run-host.clan)."""

from __future__ import annotations

import json
import os
from pathlib import Path
from types import SimpleNamespace

from ..folder import Folder
from ..limits import Limits
from ..model import PRODUCER_ROUTES, ClaudeTurns
from ..sources import Page, Scope, Source, text_pages
from ..workflow import Outcome, Run
from .engine import Engine, bundle
from .tools import set_tools
from .workflow import set_workflow
from .workspace import SetWorkspace

PICTURES = {".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif"}
TEXTS = (".txt", ".md", ".csv", ".json")
LIST_PRICE = {"claude-opus-5-5": {"inputPerMTok": 4.0, "outputPerMTok": 20.0}}     # agent_cost.DEFAULT_PRICES


def sources_from(folder: Path, scope: Scope) -> tuple[list[Source], list[str]]:
    """The files of a folder, in name order, and what was left out. A PDF is not read here: save it as text or pictures."""
    out, left = [], []
    mine = dict(tenant=scope.tenant, client=scope.client, campaign=scope.campaign, internal=False, from_client=True)
    for n, f in enumerate(sorted(p for p in folder.iterdir() if p.is_file() and not p.name.startswith("."))):
        sid = f"f{n + 1}"
        ext = f.suffix.lower()
        if ext in PICTURES:
            out.append(Source(sid, f.name, "picture", (Page(f.stem.replace("_", " "), (PICTURES[ext], lambda p=f: p.read_bytes())),), **mine))
        elif ext in TEXTS:
            out.append(Source(sid, f.name, "document", text_pages(f.read_text(encoding="utf-8", errors="replace")), **mine))
        else:
            left.append(f.name)
    return out, left


def prices(margin: float) -> dict:
    """The list prices raised by `margin` (0.10: 10 %), held until Bedrock's own eu-west-1 price is known (owner, 2026-12-30)."""
    return {m: {k: round(v * (1 + margin), 6) for k, v in p.items()} for m, p in LIST_PRICE.items()}


def bedrock_client(local: bool = True):
    """Claude on Bedrock. `local`: a person's machine, with the napkin profile; the run task uses its role."""
    from director.model import build_wire
    if local:
        os.environ.setdefault("AWS_PROFILE", "napkin")
    settings = SimpleNamespace(model_api="bedrock", model_bedrock_endpoint="runtime",
                               model_region=os.environ.get("NAPKIN_MODEL_REGION") or "eu-west-1",
                               model_base_url=None, model_api_key=None, model_extra_body=None)
    return build_wire(settings)


def run_set(folder: Path, *, plan: dict | None = None, sources: Path | None = None, limits: dict | None = None,
            margin: float | None = None, wire=None, engine: Engine | None = None, **run_kw) -> tuple[Outcome, dict | None]:
    """Start a set run in `folder`, or carry it on. Gives what it came to and, when it is done, its result."""
    folder = Path(folder)
    keep = Folder(folder)
    saved = json.loads(keep.read("run.json") or b"null")
    if saved is None:
        if plan is None or sources is None or not limits:
            raise SystemExit("A new run needs --set, --sources and --usd.")
        saved = {"sources": str(Path(sources).resolve()), "limits": limits, "margin": 0.10 if margin is None else margin,
                 "scope": {"tenant": "local", "client": "trial", "campaign": folder.resolve().name}}
        keep.write("run.json", json.dumps(saved, indent=2).encode())
    if limits:
        saved["limits"] = {**saved["limits"], **limits}
        keep.write("run.json", json.dumps(saved, indent=2).encode())
    scope = Scope(**saved["scope"])
    files, left = sources_from(Path(saved["sources"]), scope)
    if left:
        print(f"Left out, as they cannot be read here: {', '.join(left)}")
    return work_set(folder, keep, scope=scope, files=files, plan=plan, limits=saved["limits"], margin=saved["margin"],
                    wire=wire or bedrock_client(), engine=engine, **run_kw)


def work_set(where, keep: Folder, *, scope: Scope, files: list[Source], plan: dict | None, limits: dict, margin: float,
             wire, engine: Engine | None = None, **run_kw) -> tuple[Outcome, dict | None]:
    """One go at a set run whose record is at `where` (a folder or a Store) and whose files are in `keep`: on the
    command line a folder, in the run task the run's prefix in S3 (serve.py)."""
    from director.model_routes import Routes
    model = ClaudeTurns(wire, Routes(wire.api, "eu.anthropic.claude-opus-5-5", source=json.dumps(PRODUCER_ROUTES)),
                        prices=prices(margin))
    own = engine is None
    engine = engine or Engine(bundle())
    try:
        ws = SetWorkspace(keep, engine, plan)
        run = Run(folder=where, scope=scope, workflow=set_workflow(engine), tools=set_tools(engine), sources=files,
                  workspace=ws, model=model, limits=Limits(**limits), made_of={"set_engine": engine.sha}, **run_kw)
        out = run.go()
        result = None
        if out.status == "done":
            result = ws.result()
            keep.write("result.json", json.dumps(result, ensure_ascii=False, indent=1).encode())
        return out, result
    finally:
        if own:
            engine.close()
