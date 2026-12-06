"""The handler registry (W2-C1, decisions M2 / M4).

Explicit registration, in this one file: `name -> {major: module}`. No
decorators, no import side effects, no discovery. A pipeline names
`handler: name@major`; resolution is exact — an unknown name, a handler
registered for another task, or an unimplemented major is a hard error, never
a fall-through. Every installed pipeline is resolved at startup, so a typo
fails the deploy, not the first request.
"""

from __future__ import annotations

import re
from pathlib import Path

from .capabilities import CAPABILITY_VERSION
from .handlers import (answer_question, ask_research, attach_production, brand_build, brand_identify, build_deck, compose_report, draft_brief, extract_ask, fetch_deck_file,
                       fetch_ideation_file, fetch_territories_file, fix_parts, reconsider, regenerate_field, research_lens, run_ideation, run_territories,
                       start_campaign, synthesise_findings)
from .util import bad

REGISTRY = {
    "extract_ask": {1: extract_ask},
    "research_lens": {1: research_lens},
    "synthesise_findings": {1: synthesise_findings},
    "start_campaign": {1: start_campaign},
    "answer_question": {1: answer_question},
    "compose_report": {1: compose_report},
    "draft_brief": {1: draft_brief},
    "regenerate_field": {1: regenerate_field},
    "fix_parts": {1: fix_parts},
    "ask_research": {1: ask_research},
    "reconsider": {2: reconsider},
    "build_deck": {1: build_deck},
    "attach_production": {1: attach_production},
    "fetch_deck_file": {1: fetch_deck_file},
    "run_territories": {1: run_territories},
    "fetch_territories_file": {1: fetch_territories_file},
    "run_ideation": {1: run_ideation},
    "fetch_ideation_file": {1: fetch_ideation_file},
    "brand_identify": {1: brand_identify},
    "brand_build": {1: brand_build},
}
# Used only when a document carries no pipeline: the declared built-in map.
BUILTIN_PIPELINE = {
    "extract_ask": "extract_ask@1", "research_lens": "research_lens@1",
    "synthesise_findings": "synthesise_findings@1", "start_campaign": "start_campaign@1",
    "answer_question": "answer_question@1", "compose_report": "compose_report@1",
    "draft_brief": "draft_brief@1", "regenerate_field": "regenerate_field@1",
    "ask_research": "ask_research@1", "fix_parts": "fix_parts@1",
    "reconsider": "reconsider@2", "build_deck": "build_deck@1",
    "attach_production": "attach_production@1", "fetch_deck_file": "fetch_deck_file@1",
    "run_territories": "run_territories@1", "fetch_territories_file": "fetch_territories_file@1",
    "run_ideation": "run_ideation@1", "fetch_ideation_file": "fetch_ideation_file@1",
    "brand_identify": "brand_identify@1", "brand_build": "brand_build@1",
}
TASKS = set(BUILTIN_PIPELINE) | {"job_status", "cancel_job"}


class RegistryError(Exception):
    pass


def lookup(declared: str, task: str):
    """'name@major' for `task` -> (module, 'name@major.minor'). Raises 400 unknown_handler."""
    m = re.fullmatch(r"([a-z_]+)@(\d+)(?:\.\d+)*", str(declared or ""))
    if not m:
        raise bad(f"handler '{declared}' for task '{task}' is not name@major", "unknown_handler")
    name, major = m.group(1), int(m.group(2))
    reg = REGISTRY.get(name)
    if reg is None:
        raise bad(f"no handler named '{name}' is registered (registered: {', '.join(sorted(REGISTRY))})",
                  "unknown_handler")
    mod = reg.get(major)
    if mod is None:
        raise bad(f"handler '{name}' has no major version {major} (registered: {sorted(reg)})", "unknown_handler")
    if mod.TASK != task:
        raise bad(f"handler '{name}' implements task '{mod.TASK}', not '{task}'", "unknown_handler")
    return mod, f"{mod.NAME}@{mod.VERSION}"


# Tasks added after documents were made: a document whose pipeline predates
# one may still use it, through the built-in handler, until it declares it.
# Tasks added after documents already carried their pipeline: such a document resolves them from the
# built-in map. answer_question: a brief made before Brief Maker declared it could never answer its
# intake questions (UAT round 4, 2026-11-12: every answer refused as unknown_task, the job waited 90 s).
LATER_TASKS = {"ask_research", "reconsider", "fix_parts", "answer_question", "build_deck", "attach_production", "fetch_deck_file",
               "run_territories", "fetch_territories_file", "run_ideation", "fetch_ideation_file", "brand_identify", "brand_build"}


def resolve(task: str, clan: dict):
    """The document's pipeline decides; no pipeline -> the built-in map."""
    pipeline = clan.get("pipeline")
    if pipeline and task in LATER_TASKS and isinstance(pipeline, dict):
        decl = (pipeline.get("tasks") or {}).get(task)
        if decl is None or (isinstance(decl, dict) and not decl.get("handler")):   # not declared, or declared with no handler yet
            return lookup(BUILTIN_PIPELINE[task], task)
    if pipeline:
        if not isinstance(pipeline, dict) or not isinstance(pipeline.get("tasks"), dict):
            raise bad("clan.pipeline is present but has no tasks map")
        decl = pipeline["tasks"].get(task)
        if decl is None:
            raise bad(f"task '{task}' is not declared by this document's pipeline", "unknown_task")
        declared = decl.get("handler") if isinstance(decl, dict) else decl
    else:
        declared = BUILTIN_PIPELINE[task]
    return lookup(declared, task)


def parse_pipeline(text: str) -> dict:
    """task -> declared handler, from a pipeline.yaml (no YAML dependency)."""
    out, in_tasks, cur = {}, False, None
    for line in text.splitlines():
        if re.match(r"^tasks:\s*$", line):
            in_tasks = True
            continue
        if in_tasks and re.match(r"^\S", line):
            break
        m = re.match(r"^  ([a-z_]+):\s*$", line)
        if in_tasks and m:
            cur = m.group(1)
        m = re.match(r"^    handler:\s*(\S+)\s*$", line)
        if in_tasks and cur and m:
            out[cur] = m.group(1)
    return out


def check_modules():
    for name, majors in REGISTRY.items():
        for major, mod in majors.items():
            if mod.NAME != name or int(mod.VERSION.split(".")[0]) != major:
                raise RegistryError(f"{mod.__name__} is registered as {name}@{major} but declares "
                                    f"{mod.NAME}@{mod.VERSION}")
            if mod.CAPABILITY_MAJOR != CAPABILITY_VERSION:
                raise RegistryError(f"{name}@{mod.VERSION} needs capability v{mod.CAPABILITY_MAJOR}; the middleware "
                                    f"provides v{CAPABILITY_VERSION}")


def resolve_at_startup(pipeline_files: list[str]) -> dict:
    """Resolve every handler every installed pipeline names; raise on the first
    that does not resolve, naming what is available."""
    check_modules()
    resolved = {}
    for path in pipeline_files:
        decls = parse_pipeline(Path(path).read_text())
        for task, declared in decls.items():
            if task not in TASKS:
                raise RegistryError(f"{path}: task '{task}' is not in napkin.middleware/1")
            try:
                resolved[(path, task)] = lookup(declared, task)[1]
            except Exception as e:
                raise RegistryError(f"{path}: {getattr(e, 'message', e)}") from None
    return resolved
