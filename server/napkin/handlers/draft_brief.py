"""draft_brief@1 — Brief Maker: extract -> draft -> judge, one job (middleware-api.md §10).

The job is the middleware's own: planned (plan, research, whole draft,
whole review; brief/planned.py), which falls back to the field-by-field drafters and judge
(brief/job.py) when it cannot plan. With input.intake the planned job may stop once, after
the capture, to ask the planner a few questions (brief/intake.py); the others never do. input.redraft
says the brief is drafted again in place; the planned job reads the parts as they stand from the data
either way (planned._current). input.only_empty finishes a brief a run was cut short on: the parts that hold words are
kept and only the empty ones are written."""

from ..brief.capture import build_materials
from ..brief.fields import KEYS, filled, get
from ..brief.planned import PlannedBriefJob
from ..doc import ctx_data
from ..util import bad

NAME, TASK, VERSION, KIND, CAPABILITY_MAJOR = "draft_brief", "draft_brief", "1.0", "brief", 1


def start(req, caps, settings, jid):
    """Validate now (a 400 before any job); build the job (the caller starts it)."""
    data = ctx_data(req.clan)
    if data.get("locked") is True:
        raise bad("the brief is locked: nothing may be drafted into it")
    mats = build_materials(req.inp, data)
    intake = req.inp.get("intake", False)
    if not isinstance(intake, bool):
        raise bad("input.intake must be true or false")
    redraft = req.inp.get("redraft", False)  # Draft it again, in place (features/brief-redraft-in-place)
    if not isinstance(redraft, bool):
        raise bad("input.redraft must be true or false")
    only_empty = req.inp.get("only_empty", False)  # Finish the brief: write the empty parts, keep the rest
    if not isinstance(only_empty, bool):
        raise bad("input.only_empty must be true or false")
    if only_empty and all(filled(get(data, k)) for k in KEYS if k != "open_questions"):
        raise bad("every part of the brief is already written")
    desk_client = req.inp.get("client", "")  # the desk's client name (the manifest's): intake does not ask for it
    if not isinstance(desk_client, str):
        raise bad("input.client must be text")
    judge = getattr(settings, "brief_judge", "review")
    return PlannedBriefJob(jid, TASK, req.handler, req, caps, mats=mats, desk_client=desk_client.strip()[:200],
                           research_max=getattr(settings, "brief_research_max", 3), judge=judge,
                           intake_wait=getattr(settings, "brief_intake_wait", 1800) if intake else 0,
                           intake_max=getattr(settings, "brief_intake_max", 3), redraft=redraft,
                           only_empty=only_empty)
