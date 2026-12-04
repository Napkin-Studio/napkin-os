"""draft_brief@1 — Brief Maker: extract -> draft -> judge, one job (middleware-api.md §10).

With NAPKIN_BRIEF_ENGINE_URL set, the brief engine drafts it and the job maps
its answer (§10.14); the middleware's own stages run when the engine gives
nothing. Unset, the job is the middleware's own: planned (plan, research, whole draft,
whole review; brief/planned.py) unless NAPKIN_BRIEF_FLOW=fields keeps the
field-by-field drafters and judge. With input.intake the planned job may stop once, after
the capture, to ask the planner a few questions (brief/intake.py); the others never do. input.redraft
says the brief is drafted again in place; the planned job reads the parts as they stand from the data
either way (planned._current)."""

from ..brief import engine
from ..brief.capture import build_materials
from ..brief.job import BriefJob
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
    desk_client = req.inp.get("client", "")  # the desk's client name (the manifest's): intake does not ask for it
    if not isinstance(desk_client, str):
        raise bad("input.client must be text")
    port = engine.port_for(settings)
    judge = getattr(settings, "brief_judge", "review")
    if port is not None:
        if judge == "jev":
            from ..brief.engine_checked import EngineCheckedBriefJob
            return EngineCheckedBriefJob(jid, TASK, req.handler, req, caps, mats=mats, port=port)
        return engine.EngineBriefJob(jid, TASK, req.handler, req, caps, mats=mats, port=port)
    if getattr(settings, "brief_flow", "planned") == "fields":
        return BriefJob(jid, TASK, req.handler, req, caps, mats=mats)
    return PlannedBriefJob(jid, TASK, req.handler, req, caps, mats=mats, desk_client=desk_client.strip()[:200],
                           research_max=getattr(settings, "brief_research_max", 3), judge=judge,
                           intake_wait=getattr(settings, "brief_intake_wait", 600) if intake else 0,
                           intake_max=getattr(settings, "brief_intake_max", 3), redraft=redraft)
