"""The model steps of run_ideation@1 (docs/contracts/ideation.md §5): each calls ``engine/territory/board.py`` (and, for the insights and the
campaigns, the Territories runner's insights stage and ``world``'s develop) on the document's own store, spend and lock, the way
``runner._move`` does for a person's move on a route.

Each step returns a ``Result`` the Territories job reads (``doc``, the ledger as ``decisions``, ``info``, ``refusals``, ``busy``, ``stopped``)
plus ``records``, the board engine's decision records, and ``note``, what was done in words. A request the board cannot take
(``board.Refused``) and a failed or capped call are refusals in words: nothing is written but what was paid for, in the history.
"""
from __future__ import annotations

import copy
import json
from dataclasses import dataclass, field

from ..doc import apply_patch
from . import job as J

SEED_AGENTS = ("core", "feel", "opposite", "adjacent", "outside")
NO_BRIEF_INSIGHTS = "No brief or research is linked to this board, so there are no insights to find. Link a brief, then try again."


@dataclass
class Result:
    doc: dict
    decisions: list = field(default_factory=list)
    info: dict = field(default_factory=dict)
    busy: bool = False
    stopped: bool = False
    refusals: list = field(default_factory=list)
    records: list = field(default_factory=list)
    note: str = ""


def _engine():
    import importlib
    return (importlib.import_module("territory.runner"), importlib.import_module("territory.board"), importlib.import_module("territory.gates"),
            importlib.import_module("territory.spend"))


def _watching(job, inner):
    """The session's llm, telling the job who is at work: a seed call names its agent; a call coming back counts it (seed's five)."""
    def llm(stage, system, user):
        agent = None
        if stage == "board_seed":
            try:
                agent = json.loads(user).get("agent")
            except (ValueError, AttributeError):
                agent = None
        out = inner(stage, system, user)
        if agent:
            job.progress({"agent": agent, "done": True})
        return out
    return llm


def locked(job, doc: dict, ctx: dict, fn) -> Result:
    """Run ``fn(prepared_doc, llm) -> Result`` on the document's store, under its lock, with one Spend (the cap, the never-paid-twice record).
    A refusal, a cap or any failure comes back in words; what was paid is in ``decisions`` either way."""
    runner, board, _, sp = _engine()
    store = ctx["store"]
    lock = runner._lock_of(store)
    if not lock.acquire(blocking=False):
        return Result(doc, busy=True, info={"busy": True}, refusals=[runner.BUSY_WORDS])
    try:
        session = runner._Session(store, ctx["llm"], cancel=ctx["cancel"], cap_usd=None, doc_id=ctx["doc_id"], on_line=ctx["on_line"])
        llm = _watching(job, session.llm)
        try:
            res = fn(runner.prepare(doc), llm)
        except board.Refused as e:
            res = Result(doc, refusals=[str(e)])
        except sp.CapReached as e:
            res = Result(doc, refusals=[str(e)])
        except Exception:     # noqa: BLE001 - words, never a trace
            J.tjob.log.exception("%s step %s failed", job.task, job.step)
            res = Result(doc, refusals=[runner.STOPPED_WORDS if session.stopped else runner.UNEXPECTED_WORDS], stopped=session.stopped)
        res.decisions = session.spend.decisions()
        res.info = {"calls": dict(session.counts), **runner._telemetry(session), **(res.info or {})}
        res.stopped = res.stopped or session.stopped
        return res
    finally:
        lock.release()


def _apply(doc: dict, out: dict) -> dict:
    return apply_patch(doc, out["patch"]) if out.get("patch") else doc


def _done(doc: dict, out: dict, note: str) -> Result:
    """A board engine's output as a Result: written when it made something, refused in words when it made nothing and said why."""
    if out.get("error") and not out.get("patch") and not out.get("decisions"):
        return Result(doc, refusals=[out["error"]], info={"dropped": out.get("dropped") or []})
    words = note if not out.get("error") else f"{note} {out['error']}"
    return Result(_apply(doc, out), records=list(out.get("decisions") or []), info={"dropped": out.get("dropped") or []}, note=words.strip())


def _kw(ctx: dict) -> dict:
    return {"facts": ctx.get("facts"), "findings": ctx.get("findings")}


def _seed_cards(doc: dict) -> bool:
    return any(isinstance(c, dict) and c.get("push") == "seed" for c in ((doc.get("board") or {}).get("ideas") or {}).values())


def _live(doc: dict) -> dict:
    return {k: c for k, c in ((doc.get("board") or {}).get("ideas") or {}).items() if isinstance(c, dict) and c.get("state", "live") == "live"}


def _plural(n: int, word: str) -> str:
    return f"{n} {word}{'' if n == 1 else 's'}"


def _seed_reading(doc: dict) -> str:
    n = len((doc.get("focus") or {}).get("insights") or [])
    return f"the {_plural(n, 'insight')}" if n else "the room's cards"


def held_paths(job, doc: dict) -> set:
    """The board's leaf paths a person holds, from the document's decision chain (``napkin.held``, middleware-api.md §10.5)."""
    from ..doc import ctx_decisions
    from ..held import held
    b = doc.get("board") or {}
    paths = []
    for k in (b.get("ideas") or {}):
        paths += [f"board.ideas.{k}.{leaf}" for leaf in ("theme", "suggested", "from", "rests_on")]
    for k in (b.get("themes") or {}):
        paths += [f"board.themes.{k}.{leaf}" for leaf in ("name", "named_by", "line", "was", "rests_on")]
    return held(job.doc, doc, ctx_decisions(job.clan or {}), paths)


def _open_campaigns_gate(doc: dict, ctx: dict) -> dict:
    """After themes are found or cards filed: the campaigns gate opens once a theme holds cards (the board's next stop), as ``next_step`` says."""
    _, _, gates, _ = _engine()
    run = doc.get("run") or {}
    if run.get("state") not in (None, "draft"):
        return doc
    n = gates.next_step(doc, findings=ctx.get("findings"))
    return gates.open_gate(doc, "campaigns", findings=ctx.get("findings")) if n["do"] == "open_gate" and n["gate"] == "campaigns" else doc


# ---------------------------------------------------------------- the steps


def insights(job, doc: dict, ctx: dict) -> Result:
    """The insights (the Territories runner's insights stage, no Pick gate), then the starters once, when the board has none yet.

    Found again (a brief changed), the new set replaces ``focus.insights``; ``board.relink`` then keeps every card's and theme's link whole:
    a new insight with an old one's words keeps the old id; a link an agent wrote to an insight that is gone is taken off (one decision per
    card or theme); a link a person holds (a person's card, or a held leaf) is never written, and the insight it names is kept after the
    new ones."""
    runner, board, _, _ = _engine()
    from territory import carried
    inp = carried.engine_input(doc, ctx.get("facts"), ctx.get("findings"), ctx.get("sources"))
    if not (inp["brief"] or inp["facts"] or inp["findings"]):
        return Result(doc, refusals=[NO_BRIEF_INSIGHTS])
    job.working(None, "the brief and the research")
    held = held_paths(job, doc)

    def go(d, llm):
        session = type("S", (), {})()
        session.llm, session.store = llm, ctx["store"]
        session.counts = {}
        run0 = copy.deepcopy(d.get("run") or {})
        before = copy.deepcopy((d.get("focus") or {}).get("insights") or [])
        d = runner._insights_stage(session, d, ctx.get("facts"), ctx.get("findings"), ctx.get("sources"), None, None, "")
        job.progress({})
        if (d.get("run") or {}).get("state") == "failed":      # said in words; the board and the run stay as they were
            return Result(doc, refusals=[str(((d.get("run") or {}).get("error") or {}).get("message") or "The insights could not be made.")])
        d["run"] = run0                 # no Pick gate on a board: the insights change nothing about where the run stands
        d["run"].pop("error", None)
        n = len((d.get("focus") or {}).get("insights") or [])
        note = f"Found {_plural(n, 'insight')}."
        if before:                      # found again: the board's links to the insights stay whole (board.relink)
            rel = board.relink(d, before, held)
            d, relinked = _apply(d, rel), list(rel["decisions"])
        else:
            relinked = []
        if _seed_cards(d):
            return Result(d, note=note, records=relinked)
        job.working(SEED_AGENTS[0], _seed_reading(d), setting_off=SEED_AGENTS)
        out = board.seed(d, llm, **_kw(ctx))
        r = _done(d, out, note + " The agents put up their starters.")
        if r.refusals:          # the insights stand; the starters did not come: said, not failed
            return Result(d, note=note + " " + r.refusals[0], info=r.info, records=relinked)
        r.records = relinked + r.records
        return r
    return locked(job, doc, ctx, go)


def seed_ideas(job, doc: dict, ctx: dict) -> Result:
    _, board, _, _ = _engine()
    job.working(SEED_AGENTS[0], _seed_reading(doc), setting_off=SEED_AGENTS)
    return locked(job, doc, ctx, lambda d, llm: _done(d, board.seed(d, llm, **_kw(ctx)), "The agents put up their starters."))


def push_idea(job, doc: dict, ctx: dict, card: str, kind: str, instruction: str | None) -> Result:
    _, board, _, _ = _engine()
    c = ((doc.get("board") or {}).get("ideas") or {}).get(card)
    if isinstance(c, dict) and kind in board.PUSH_KINDS:
        job.working(board.push_agent(c, kind), c.get("text"))
    return locked(job, doc, ctx, lambda d, llm: _done(d, board.push(d, llm, card, kind, instruction, **_kw(ctx)), "New cards are on the board."))


def combine_ideas(job, doc: dict, ctx: dict, cards: list, instruction: str | None) -> Result:
    _, board, _, _ = _engine()
    ideas = (doc.get("board") or {}).get("ideas") or {}
    first = next((ideas[c].get("text") for c in cards if isinstance(ideas.get(c), dict)), "")
    job.working("core", f"{J.clip(first, 40)} and {_plural(len(cards) - 1, 'more card')}" if first and len(cards) > 1 else first)
    return locked(job, doc, ctx, lambda d, llm: _done(d, board.combine(d, llm, cards, instruction, **_kw(ctx)), "The combined card is on the board."))


def thin_areas(job, doc: dict, ctx: dict) -> Result:
    """Where the board is thin after the themes, and a few cards there (``board.thin``)."""
    _, board, _, _ = _engine()
    job.working(board.THIN_LOOKER, f"the {_plural(len(((doc.get('board') or {}).get('themes') or {})), 'theme')}")
    return locked(job, doc, ctx, lambda d, llm: _done(d, board.thin(d, llm, **_kw(ctx)), "Cards for the thin areas are on the board."))


def caption_picture(job, doc: dict, ctx: dict, card: str, image: dict) -> Result:
    """What a picture card shows, in one sentence, from the picture the page sent (written once; ``board.caption``)."""
    _, board, _, _ = _engine()
    c = ((doc.get("board") or {}).get("ideas") or {}).get(card)
    job.working(board.SORTER, (c or {}).get("text") or "the picture")
    return locked(job, doc, ctx, lambda d, llm: _done(d, board.caption(d, llm, card, image, **_kw(ctx)), "The picture's caption is on its card."))


def suggest_sources(job, doc: dict, ctx: dict) -> Result:
    _, board, _, _ = _engine()
    n = len([c for c in _live(doc).values() if c.get("by") == "person"])
    job.working(board.SORTER, f"the room's {_plural(n, 'card')}")
    held = held_paths(job, doc)
    return locked(job, doc, ctx, lambda d, llm: _done(d, board.suggest(d, llm, held=held, **_kw(ctx)), "Sources suggested for the room's cards."))


def find_themes(job, doc: dict, ctx: dict) -> Result:
    _, board, _, _ = _engine()
    job.working(board.SORTER, f"the {_plural(len(_live(doc)), 'card')}")
    held = held_paths(job, doc)

    def go(d, llm):
        r = _done(d, board.themes(d, llm, held, **_kw(ctx)), "The themes are on the board.")
        if not r.refusals:
            r.doc = _open_campaigns_gate(r.doc, ctx)
        return r
    return locked(job, doc, ctx, go)


def file_ideas(job, doc: dict, ctx: dict) -> Result:
    _, board, _, _ = _engine()
    todo = [c for c in _live(doc).values() if not c.get("theme")]
    job.working(board.SORTER, f"the {_plural(len(todo), 'new card')}")
    held = held_paths(job, doc)

    def go(d, llm):
        r = _done(d, board.file(d, llm, held, **_kw(ctx)), "The new cards are filed.")
        if not r.refusals:
            r.doc = _open_campaigns_gate(r.doc, ctx)
        return r
    return locked(job, doc, ctx, go)


def redesign_theme(job, doc: dict, ctx: dict, theme: str) -> Result:
    _, board, _, _ = _engine()
    t = ((doc.get("board") or {}).get("themes") or {}).get(theme)
    job.working(board.SORTER, (t or {}).get("name") or "the theme")
    held = held_paths(job, doc)
    return locked(job, doc, ctx, lambda d, llm: _done(d, board.redesign(d, llm, theme, held, **_kw(ctx)), "The theme is redesigned."))


def _drop_routes(doc: dict, ids: set) -> dict:
    """The document without these routes, and without what pointed at them (their greenlight entries and asks)."""
    d = copy.deepcopy(doc)
    d["territories"] = [t for t in d.get("territories") or [] if t.get("id") not in ids]
    d["greenlit"] = [g for g in d.get("greenlit") or [] if g.get("territory_id") not in ids]
    if "asks" in d:
        d["asks"] = [a for a in d["asks"] if a.get("territory_id") not in ids]
    return d


def build_campaigns(job, doc: dict, ctx: dict, by: str) -> Result:
    """Build the campaigns: the press is the ``campaigns`` gate's approval (recorded in ``run.approvals`` as ``gates.approve`` records any
    approval); then, for each theme with cards, one campaign (``board.shape``) that replaces the route an earlier build made for that theme;
    then develop runs (``world``'s stage through ``gates.drive``), as it runs after Explore in Territories, and the Greenlight gate opens."""
    runner, board, gates, sp = _engine()
    from territory import world
    findings = ctx.get("findings")
    themes = gates.themes_with_cards(doc)
    if not themes:
        return Result(doc, refusals=["Put some cards in a theme first: a campaign is built from a theme's cards."])
    d0 = runner.prepare(doc)
    d0 = gates.open_gate(d0, "campaigns", findings=findings)
    d0, ref = gates.approve(d0, "campaigns", by, findings=findings)
    if ref:
        return Result(doc, refusals=ref)
    names = {k: ((doc.get("board") or {}).get("themes") or {}).get(k, {}).get("name") or "a theme" for k in themes}
    job.total_n = len(themes) + 1

    # A campaign built from a theme that is gone or now holds no cards is taken off with this build: Build makes the campaigns match the themes
    # (UAT 2026-12-21 R16/R17: an emptied theme kept its old campaign, so the page said "the themes changed" after every build).
    orphans = {t["id"] for t in doc.get("territories") or [] if (t.get("origin") or {}).get("kind") == "board" and (t.get("origin") or {}).get("theme") not in themes}

    def go(d, llm):
        d = _drop_routes(d0, orphans) if orphans else copy.deepcopy(d0)
        records, errors, dropped = [], [], []
        gone = [{"agent": "engine", "action": "remove_campaign", "targets": [f"territories[{i}]"], "cites": [], "item": i,
                 "rationale": "Took off the campaign built from a theme that is gone or holds no cards now."} for i in sorted(orphans)]
        for tid in themes:
            job.working(board.BUILDER, names[tid])
            old = {t["id"] for t in d.get("territories") or [] if (t.get("origin") or {}).get("kind") == "board" and (t.get("origin") or {}).get("theme") == tid}
            base = _drop_routes(d, old)
            out = board.shape(base, llm, tid, **_kw(ctx))
            job.progress({})
            dropped += out.get("dropped") or []
            if not out.get("patch"):
                errors.append(f"{names[tid]}: {out.get('error') or 'no campaign held up.'}")
                continue          # the campaign an earlier build made for this theme stays until a new one replaces it
            d = _apply(base, out)
            for r in out.get("decisions") or []:
                r = dict(r)
                if old:
                    r["targets"] = [*r["targets"], *[f"territories[{i}]" for i in sorted(old)]]
                    r["rationale"] = (r.get("rationale") or "") + " It replaces the campaign an earlier build made for this theme."
                records.append(r)
        if not records:
            return Result(doc, refusals=[" ".join(errors) or "No campaign could be built. Try again."], info={"dropped": dropped})
        records = gone + records
        d["run"].update(state="building", stage="campaigns", gate=None, stages=gates._stages(d, "campaigns"))
        job.working(board.BUILDER, f"the {_plural(len([t for t in d['territories'] if t.get('status') == 'live' and t.get('state') == 'found']), 'campaign')}")
        before = {t["id"]: t.get("state") for t in d.get("territories") or []}
        kw = dict(facts=ctx.get("facts"), findings=findings, sources=ctx.get("sources"), marks=ctx.get("marks"), cancel=ctx.get("cancel"))
        d = gates.drive(d, {"develop": world.stage(llm, **kw)}, findings=findings)
        job.progress({})
        for t in d.get("territories") or []:
            if t.get("state") == "developed" and before.get(t["id"]) == "found":
                records.append({"agent": "engine", "action": "develop_campaign", "targets": [f"territories[{t['id']}]"],
                                "cites": [c for c in t.get("evidence") or [] if isinstance(c, str)],
                                "rationale": f"Developed {J.clip(t.get('name'), 80)} into a world, with its checks and the blind judge's rank.", "item": t["id"]})
        n = len([r for r in records if r["action"] == "build_campaign"])
        note = f"Built {_plural(n, 'campaign')}." + (" " + " ".join(errors) if errors else "")
        if (d.get("run") or {}).get("state") == "gate":
            note += " Waiting for you to greenlight."
        return Result(d, records=records, info={"dropped": dropped, "errors": errors}, note=note)
    return locked(job, doc, ctx, go)
