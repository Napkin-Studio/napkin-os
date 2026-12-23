"""run_ideation@1: Ideation, one step of a board, in this process (docs/contracts/ideation.md §5, middleware-api.md §13a).

One task with a ``step``, as the app calls it (app/templates/ideation/app/pipeline.yaml):

    insights            the insights from the linked brief and research (no Pick gate); then the starters, once, if the board has none   long
    seed_ideas          the five agents' starters, 3-5 cards each                                                                       long
    push_idea           card, kind (same, opposite, next, rival, words), instruction?: 2-3 cards built on one (1 for rival)            long
    combine_ideas       cards[], instruction?: one card with several parents                                                            long
    suggest_sources     sources the room's own cards could rest on                                                                      long
    find_themes         3-5 themes, every card not held placed in one                                                                   long
    file_ideas          the unfiled cards into the themes (may add one theme)                                                            long
    redesign_theme      theme: its line (and its name, unless a person named it)                                                        long
    caption_picture     card, image {media_type, data}: what a picture card shows, in one sentence, written once (the page sends it)  long
    thin_areas          after the themes: at most 3 directions the board is thin in, 1-2 cards in each, as that direction's agent      long
    build_campaigns     by: the press is the campaigns approval; one campaign per theme with cards, then develop, then Greenlight        long
    more, push, rerank_routes                      one route's lines, its world again, the blind judge again                         long
    recheck                                        territory_id: one route's checks again on its words as they stand, and the rank  long
    greenlight_route, remove_route, answer_ask, record_review, approve, send_routes, set_lead, star_line, keep_feel, set_final,
    set_rights, pin_quote, place_pictures          the gates' moves and a person's choices about a world (territories/moves.py)     quick
    frames, frames_approve, frames_leave,          Make pictures on a greenlit campaign (territory/frames.py): ids alone asks (the   quick, or
    frames_material, frames_status                 cost card, nothing is called); card_id + ok true makes them, paid through the     long
                                                   spend module; a held frame placed by a named person; the material declared once
    lookup                                         the Booth's "Look it up": q alone asks (no call); lookup_id + ok true runs ONE   quick, or
                                                   search through the research port, paid through the spend module's caps          long

A document that arrives with pictures (``assets``) has every one put on the workspace store before a step reads it (territories/arrival.py).

Every model step reads the held leaf paths from the document's decision chain (``napkin.held``) and writes one decision per card, theme or
campaign (``ideation/job.py``). Adding, moving or removing a card is the page's own write and never reaches this task.
"""
from __future__ import annotations

from ..doc import ctx_data_carried
from ..ideation import steps as S
from ..ideation.job import IdeationJob
from ..territories import arrival
from ..territories import job as J
from ..territories import moves
from ..territories import to_deck  # noqa: F401  (registers the deck-maker destination of send_routes)
from ..territories import to_production  # noqa: F401  (registers the production-tool destination of send_routes)
from ..util import TaskError, bad
from .build_deck import marks_of

NAME, TASK, VERSION, KIND, CAPABILITY_MAJOR = "run_ideation", "run_ideation", "1.0", "territories", 1

BOARD_STEPS = ("insights", "seed_ideas", "push_idea", "combine_ideas", "suggest_sources", "find_themes", "file_ideas", "redesign_theme", "build_campaigns",
               "caption_picture", "thin_areas")
ROUTE_STEPS = ("more", "push", "rerank_routes", "recheck")
MODEL_STEPS = BOARD_STEPS + ROUTE_STEPS
QUICK_STEPS = (*moves.LIVE_STEPS, "lookup", "place_pictures", "greenlight_route", "remove_route", "answer_ask", "record_review", "approve", "send_routes")
#: Make pictures (engine/territory/frames.py; NAPKIN_TERRITORY_IMAGES=1 switches it on)
FRAME_STEPS = ("frames", "frames_approve", "frames_leave", "frames_material", "frames_status")
PUSH_KINDS = ("same", "opposite", "next", "rival", "words")
#: what the Booth's status reads while a route step runs (contract §6)
ROUTE_AGENT = "core"
#: the four pushes the World view offers, by name (any other text is the person's own instruction)
PUSH_WORDS = {"braver": "Push this world further: braver, bolder, more specific, same thought.", "safer": "Pull this world back: safer, plainer, less risky, same thought.",
              "more ownable": "Make this world more ownable: lines only this brand could say, same thought.",
              "more proof": "Make this world lean harder on the evidence the brief and the research carry, same thought."}


class _Done:
    """What a quick move hands the job: the runner's Result shape."""

    def __init__(self, doc, refusals=(), note=""):
        self.doc, self.refusals, self.note = doc, list(refusals), note
        self.decisions, self.info, self.busy, self.stopped = [], {}, False, False


def make_transport():
    """The Runway transport (None: the client's own https one). A test replaces this function with a fake Runway; nothing here is paid in a test."""
    return None


def make_guard_post():
    """The guard's vision check, picked by config (``territory/cloud_guard.choose``): in the cloud one Claude Haiku call per frame through Bedrock,
    under the Claude cap and in the spend ledger; otherwise None, the local Ollama guard. A failed or capped check holds the frame either way. A test
    replaces this function with a fake."""
    from territory import cloud_guard
    return cloud_guard.choose()


def _engine():
    import importlib
    try:
        runner = importlib.import_module("territory.runner")
    except ImportError as e:     # the middleware was started without the engine on its path
        raise TaskError(503, "engine_unavailable", "Ideation is not available in this middleware: the engine package is not installed.") from e
    return runner


def _arrive(doc_id, data):
    """The arrival report, or the refusal in words."""
    from territory import pictures
    try:
        return arrival.arrive(doc_id, data)
    except pictures.PictureError as e:
        return str(e)


def _cards(inp) -> list:
    v = inp.get("cards")
    if not isinstance(v, list) or not all(isinstance(x, str) and x for x in v):
        raise bad("input.cards must be a list of card ids")
    return v


def _route_name(data, tid) -> str:
    return next((t.get("name") or "" for t in data.get("territories") or [] if isinstance(t, dict) and t.get("id") == tid), "")


def start(req, caps, settings, jid):
    """Validate now (a 400 before any job, a 503 when the engine is missing); build the job (the caller starts it)."""
    inp = req.inp
    step = inp.get("step")
    if step not in MODEL_STEPS + QUICK_STEPS + FRAME_STEPS:
        raise bad(f"input.step must be one of {', '.join(MODEL_STEPS + QUICK_STEPS + FRAME_STEPS)}")
    data = ctx_data_carried(req.clan)
    if not isinstance(data, dict):
        raise bad("this document has no Ideation board to work on")
    if not isinstance(data.get("board"), dict):
        # A new board: the host starts a document as {} (a spin-off from a brief holds only upstream and projection). It is an Ideation
        # board all the same (only Ideation calls run_ideation): the engine fills the rest from Ideation's seed (runner.prepare).
        data = {**data, "board": {}}
    runner = _engine()
    clan = req.clan or {}
    facts, findings, sources = clan.get("facts"), clan.get("findings"), clan.get("sources")
    marks = marks_of(data, (clan.get("decision_chain") or {}).get("decisions") or [])
    by = moves._s(inp, "by", 80)
    rl = caps.runlog

    def on_line(kw, job=None):
        try:
            rl.model(**kw)
        except Exception:   # noqa: BLE001 - the run log never stops a run
            pass
        if job is not None:
            job.tele.line(kw)

    # The board's client's models, as the host says (clan.client_models, features/ideation-fable-consent.clan): Fable 5.2 in its Bedrock
    # project for a client whose ideas may use it, Opus 5.5 otherwise. Never read from the page's input. A host that sends nothing: on.
    import importlib
    fable_ok = ((clan.get("client_models") or {}) if isinstance(clan.get("client_models"), dict) else {}).get("fable", True) is not False
    idea_model, idea_project = importlib.import_module("territory.llm").idea_choice(fable_ok)

    def model(job):
        llm = J.make_llm()
        try:
            llm.idea_model, llm.idea_project = idea_model, idea_project
        except AttributeError:    # a stand-in that keeps no attributes
            pass
        return llm

    def ctx(job):
        store = runner.Store.for_doc(req.doc)
        job.store, job.seg_base = store, len(store.segments())
        return dict(llm=model(job), store=store, facts=facts, findings=findings, sources=sources, marks=marks, cancel=job.cancel_event,
                    doc_id=req.doc, on_line=lambda kw: on_line(kw, job))

    def make(call, total=1, **kw):
        return IdeationJob(jid, TASK, req.handler, req, caps, step=step, total=total, call=call, **kw)

    if step in BOARD_STEPS:
        if step == "insights":
            return make(lambda job: S.insights(job, data, ctx(job)), total=1 + len(S.SEED_AGENTS))
        if step == "seed_ideas":
            return make(lambda job: S.seed_ideas(job, data, ctx(job)), total=len(S.SEED_AGENTS))
        if step == "push_idea":
            card, kind = moves.need(inp, "card", "the card to build on"), moves._s(inp, "kind", 20)
            if kind not in PUSH_KINDS:
                raise bad("input.kind must be same, opposite, next, rival or words")
            words = moves._s(inp, "instruction", 300) or None
            return make(lambda job: S.push_idea(job, data, ctx(job), card, kind, words))
        if step == "combine_ideas":
            cards, words = _cards(inp), moves._s(inp, "instruction", 300) or None
            return make(lambda job: S.combine_ideas(job, data, ctx(job), cards, words))
        if step == "caption_picture":
            card, image = moves.need(inp, "card", "the picture's card"), inp.get("image")
            if not isinstance(image, dict) or not isinstance(image.get("media_type"), str) or not isinstance(image.get("data"), str):
                raise bad("input.image must be {media_type, data}: the picture, as base64")
            return make(lambda job: S.caption_picture(job, data, ctx(job), card, image))
        if step == "redesign_theme":
            theme = moves.need(inp, "theme", "the theme to redesign")
            return make(lambda job: S.redesign_theme(job, data, ctx(job), theme))
        if step == "build_campaigns":
            # the press is the campaigns gate's approval: the step writes run.approvals.campaigns, as approve does (docs/contracts/ideation.md §2)
            return make(lambda job: S.build_campaigns(job, data, ctx(job), by), owns_person_keys=True)
        fn = getattr(S, step)
        return make(lambda job: fn(job, data, ctx(job)))
    if step in ROUTE_STEPS:
        tid = moves._s(inp, "territory_id", 80)
        reading = _route_name(data, tid) if tid else f"the {len([t for t in data.get('territories') or [] if isinstance(t, dict) and t.get('status') == 'live'])} campaigns"
        if step == "more":
            tid = moves.need(inp, "territory_id", "the route")
            n = inp.get("n")
            if n is not None and (not isinstance(n, int) or isinstance(n, bool) or n < 1):
                raise bad("input.n must be a whole number above 0")
            return make(lambda job: runner.more(data, tid, by, steer_text=moves._s(inp, "steer", 300) or None, n=n, **_route_kw(job, ctx)),
                        agent=ROUTE_AGENT, reading=reading)
        if step == "push":
            tid = moves.need(inp, "territory_id", "the route")
            ins = moves._s(inp, "instruction", 300)
            ins = PUSH_WORDS.get(ins.lower(), ins) or None
            return make(lambda job: runner.push(data, tid, by, instruction=ins, **_route_kw(job, ctx)), agent=ROUTE_AGENT, reading=reading)
        if step == "recheck":
            tid = moves.need(inp, "territory_id", "the route")
            return make(lambda job: runner.recheck(data, tid, by, **_route_kw(job, ctx)), agent=ROUTE_AGENT, reading=reading)
        return make(lambda job: runner.rerank(data, by, **_route_kw(job, ctx)), agent=ROUTE_AGENT, reading=reading)
    # the quick moves (territories/moves.py), on the members Ideation keeps
    if step in moves.LIVE_STEPS:
        mv = moves.live_move(step, inp, findings)
        job = IdeationJob(jid, TASK, req.handler, req, caps, step=step, quick=True, owns_person_keys=True, call=lambda job: _Done(*mv(data), note="Saved."))
        job.move = mv
        return job
    if step in FRAME_STEPS:
        return _frames(step, inp, req, caps, jid, data, by, on_line)
    if step == "lookup":
        return _lookup(inp, req, caps, jid, data, by, on_line)
    if step == "place_pictures":
        def place(job):
            rep = _arrive(req.doc, data)
            if isinstance(rep, str):
                return _Done(data, [rep])
            return _Done(*arrival.place(data, data, rep, territory_id=moves._s(inp, "territory_id", 80) or None,
                                           slot_id=moves._s(inp, "slot_id", 80) or None, sha256=moves._s(inp, "sha256", 80) or None))
        return IdeationJob(jid, TASK, req.handler, req, caps, step=step, quick=True, call=place)
    if step == "send_routes":
        return IdeationJob(jid, TASK, req.handler, req, caps, step=step, quick=True, owns_person_keys=True,
                           call=lambda job: _Done(*moves.send_routes(data, inp, findings, doc_id=req.doc, data=data)))
    fn = getattr(moves, step)
    return IdeationJob(jid, TASK, req.handler, req, caps, step=step, quick=True, owns_person_keys=step in ("approve", "answer_ask", "record_review"),
                       call=lambda job: _Done(*fn(data, inp, findings)))


def _route_kw(job, ctx):
    """The runner's keywords for a route step (``runner.more`` / ``push`` / ``rerank``), from the step's context."""
    c = ctx(job)
    return dict(llm=c["llm"], store=c["store"], facts=c["facts"], findings=c["findings"], sources=c["sources"], marks=c["marks"],
                cancel=c["cancel"], doc_id=c["doc_id"], on_line=c["on_line"])


def _lookup(inp, req, caps, jid, data, by, on_line):
    """The ``lookup`` step. No ``lookup_id``: ask (the OK card is the new look-up, status ask; nothing is called). ``lookup_id`` with ``ok``
    false: no. With ``ok`` true: the one paid call, in a job thread, through ``engine/territory/lookups.run`` and the spend module."""
    from territory import lookups
    lid = moves._s(inp, "lookup_id", 80)
    if not lid:
        q, proposer = moves.need(inp, "q", "what to look up"), moves._s(inp, "proposer", 160) or None
        mv = lambda d: lookups.propose(d, q, by, proposer)[:2]      # noqa: E731
        job = IdeationJob(jid, TASK, req.handler, req, caps, step="lookup", quick=True, owns_person_keys=True,
                          call=lambda job: _Done(*lookups.propose(data, q, by, proposer)))
        job.move = mv
        return job
    ok = inp.get("ok")
    if not isinstance(ok, bool):
        raise bad("input.ok must be true (look it up) or false (do not)")
    if not ok:
        return IdeationJob(jid, TASK, req.handler, req, caps, step="lookup", quick=True, owns_person_keys=True,
                           call=lambda job: _Done(*lookups.decline(data, lid, by)))
    runner = _engine()

    def go(job):
        from territory import spend as sp
        store = runner.Store.for_doc(req.doc)
        lock = runner._lock_of(store)
        if not lock.acquire(blocking=False):
            return runner._busy(data)
        try:
            spend = sp.Spend(doc=req.doc, store=store.spend_path, on_line=on_line)
            doc, refusals, note = lookups.run(data, lid, by, research=caps.research, spend=spend, market=moves._s(inp, "market", 8))
            res = _Done(doc, refusals, note)
            res.decisions = spend.decisions()
            return res
        finally:
            lock.release()
    return IdeationJob(jid, TASK, req.handler, req, caps, step="lookup", call=go)


def _picture_usd(frames) -> float:
    """What the pictures line of this document's spend record holds (Runway, dollars): read before and after a step, so the
    step's own pictures are the difference. A record already holds what earlier steps paid, and books each picture once."""
    spend = getattr(frames, "spend", None)
    return float(spend.total("runway")) if spend is not None and hasattr(spend, "total") else 0.0


def _frames(step, inp, req, caps, jid, data, by, on_line):
    """The Make pictures steps. Every refusal is the engine's, in words (``frames.Refuse``); the paid one runs in a job thread under the document's lock."""
    from territory import frames as fr
    runner = _engine()

    def ids_of():
        v = inp.get("ids")
        if v is None:
            return None
        if not isinstance(v, list) or not all(isinstance(x, str) for x in v):
            raise bad("input.ids must be a list of route ids")
        return v

    def keys_of():
        v = inp.get("keys")
        if not isinstance(v, list) or not v or not all(isinstance(x, str) for x in v):
            raise bad("input.keys must be a list of picture keys")
        return v

    ids = ids_of() if step == "frames" else None
    card_id = moves._s(inp, "card_id", 40)
    ok = inp.get("ok", True)
    if step == "frames" and not isinstance(ok, bool):
        raise bad("input.ok must be true or false")
    retry = inp.get("retry_flagged") or []
    if not isinstance(retry, list) or not all(isinstance(x, str) for x in retry):
        raise bad("input.retry_flagged must be a list of picture keys")
    retry_unknown = inp.get("retry_unknown", False)
    if not isinstance(retry_unknown, bool):
        raise bad("input.retry_unknown must be true or false")
    retry_refused = inp.get("retry_refused", False)      # Try again on frames the check refused: the planner rewrites them once more
    if not isinstance(retry_refused, bool):
        raise bad("input.retry_refused must be true or false")
    keys = keys_of() if step in ("frames_approve", "frames_leave") else None
    origin = moves._s(inp, "origin", 20)

    def engine(llm=None):
        store = runner.Store.for_doc(req.doc)
        # the client's Brand Clan the document holds (host: clan.brand_clan), the look of its frames; none: the built-in look
        return fr.Frames(data, store, arrival.blob_store(), doc_id=req.doc, llm=llm, transport=make_transport(), guard_post=make_guard_post(),
                         on_line=on_line, brand=(req.clan or {}).get("brand_clan")), store

    def run(job):
        if not fr.enabled():
            if step == "frames_status":      # the page asks on every open: a read with nothing held, never a failed job on the person's desk
                done = _Done(data)
                done.info = {"frames": {"pictures": "off", "frames": []}}     # the page shows Make pictures off, with why, before anyone presses it
                return done
            return _Done(data, ["Pictures are not switched on in this workspace."])
        f, store = engine(J.make_llm() if step == "frames" and card_id and ok else None)
        lock = runner._lock_of(store)
        if not lock.acquire(blocking=False):
            return runner._busy(data)
        paid0 = _picture_usd(f)
        try:
            if step == "frames":
                if card_id and not ok:
                    return _Done(data, [], "Not made.")
                got = (f.make(ids, card_id, retry, retry_unknown, by or "a person", retry_refused) if card_id
                       else f.ask(ids, retry, retry_unknown, by or "a person", retry_refused))
            elif step == "frames_approve":
                got = f.approve(keys, by)
            elif step == "frames_leave":
                got = f.leave(keys, by)
            elif step == "frames_material":
                got = f.declare(origin, by)
            else:
                got = f.status()
        except fr.Refuse as e:
            done = _Done(data, [str(e)])
            done.need = e.need          # what a person can answer to unblock it (the material question), for the page
            return done
        finally:
            try:   # picture lines carry dollars and no tokens, so the run log's model pricing cannot see them: add them here
                spent = _picture_usd(f) - paid0
                if spent > 0:
                    caps.runlog.picture(usd=spent)
            except Exception:   # noqa: BLE001 - the run log never stops a run
                pass
            lock.release()
        doc, refusals, note, info, decisions = got
        res = _Done(doc, refusals, note)
        res.info, res.decisions = info, decisions
        return res
    paid = step == "frames" and bool(card_id) and ok
    return IdeationJob(jid, TASK, req.handler, req, caps, step=step, quick=not paid,
                       owns_person_keys=step in ("frames_approve", "frames_leave", "frames_material"), call=run)
