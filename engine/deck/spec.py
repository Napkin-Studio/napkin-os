"""The deck contract in code: slide types, word budgets, statuses, claim bases (ADR 0016).

Kept in one module so the schema file, the assembler, the validators and the renderer agree.
"""
import os
import re

#: Every slide type the renderer has a layout for, with the word budget for the slide's
#: on-screen text (title excluded). Budgets follow the agency rule of thumb that a presented
#: slide carries one idea and is read in under ~20 seconds (see docs/deck-maker/PLAN.md §3).
SLIDE_TYPES = {
    "title":            {"words": 25,  "section": "Opening", "lean": {"title": 8, "body": 12, "block": 12}},
    "objective":        {"words": 50,  "section": "Objective", "lean": {"title": 12, "body": 25, "block": 20}},
    "brief_restated":   {"words": 90,  "section": "Your brief"},
    "scoring":          {"words": 90,  "section": "Your brief"},
    "criterion_answer": {"words": 150, "section": "Our answers"},
    "real_question":    {"words": 40,  "section": "The real question", "lean": {"title": 16, "body": 18, "block": 18}},
    "chart":            {"words": 50,  "section": "The real question"},
    "insight":          {"words": 70,  "section": "Insight", "lean": {"title": 16, "body": 25, "block": 22}},
    "audience":         {"words": 90,  "section": "Insight", "lean": {"title": 14, "body": 25, "block": 20}},
    "proposition":      {"words": 80,  "section": "Proposition", "lean": {"title": 12, "body": 35, "block": 12}},
    "person_beat":      {"words": 60,  "section": "Our view"},   # deck-beat-editor: a beat the person added at gate 1 (UAT #69: not 'Proposition')
    "territory":        {"words": 90,  "section": "Territories", "lean": {"title": 8, "body": 30, "block": 20}},
    "territory_choice": {"words": 90,  "section": "Territories"},
    "idea":             {"words": 60,  "section": "The idea", "lean": {"title": 10, "body": 20, "block": 20}},
    "execution":        {"words": 80,  "section": "The work", "lean": {"title": 6, "body": 12, "block": 12}},
    "concept":          {"words": 110, "section": "The idea"},
    "channel_roles":    {"words": 110, "section": "How it runs"},
    "innovation":       {"words": 100, "section": "How it runs"},
    "guardrails":       {"words": 120, "section": "How it runs"},
    "process":          {"words": 100, "section": "How it runs"},
    "approach":         {"words": 100, "section": "How it runs"},   # deck-carry G1: a credentials deck's sent Ideation routes, in their own words
    "measurement":      {"words": 110, "section": "Measurement"},
    "measurement_plan": {"words": 110, "section": "Measurement"},
    "timeline":         {"words": 80,  "section": "Timeline and investment"},
    "investment":       {"words": 90,  "section": "Timeline and investment"},
    "team":             {"words": 90,  "section": "Team and work"},
    "credentials":      {"words": 90,  "section": "Team and work"},
    "next_step":        {"words": 50,  "section": "Next step"},
    "appendix":         {"words": 25,  "section": "Appendix"},
    # investor (seed) decks: one point per slide, so tighter budgets
    "problem":          {"words": 60,  "section": "The problem"},
    "why_now":          {"words": 60,  "section": "Why now"},
    "solution":         {"words": 60,  "section": "Solution"},
    "product":          {"words": 70,  "section": "Product"},
    "market":           {"words": 60,  "section": "Market"},
    "business_model":   {"words": 60,  "section": "Business model"},
    "traction":         {"words": 80,  "section": "Traction"},
    "what_we_know":     {"words": 70,  "section": "What we know"},
    "competition":      {"words": 80,  "section": "Competition"},
    "gtm":              {"words": 70,  "section": "Go to market"},
    "financials":       {"words": 60,  "section": "Financials"},
    "upside":           {"words": 70,  "section": "Upside"},
    "founders":         {"words": 100, "section": "Team"},
    "ask":              {"words": 70,  "section": "The ask"},
    "risks":            {"words": 90,  "section": "Risks"},
    "close":            {"words": 30,  "section": "Close"},
    "conflicts":        {"words": 220, "section": "Appendix"},
    "questions":        {"words": 140, "section": "Appendix"},
    "requirement_trace": {"words": 220, "section": "Appendix"},
    "appendix_sources": {"words": 260, "section": "Appendix"},
}

#: Where a slide's content came from. ``needs_human`` puts a DRAFT watermark on the whole deck.
STATUSES = ("from_source", "drafted", "needs_human")

#: What a claim rests on. A claim with no refs must be one of the last three.
CLAIM_BASES = ("sourced", "creative", "opinion", "proposal")

#: Ref prefixes a claim may carry (Contract 5 §2.1 plus the deck's own two).
#:   f_   research pin            fi_  research finding
#:   doc: a client document figure or passage (doc:<doc key>#<locator>)
#:   brief: a brief field path (brief:insight, brief:objectives.behavioural)
#:   req: a requirement id (r_..)
#:   prompt: the n-th sentence (1-based) of the person's prompt (refs.prompt_sentences)
#:   answer: the person's answer to an intake question (answer:<qid>)
REF_PREFIXES = ("f_", "fi_", "doc:", "brief:", "req:", "prompt:", "answer:")

#: A deck built from only a prompt, or a prompt and documents, has thin evidence (ADR 0028).
THIN_TIERS = ("prompt", "prompt+documents")
#: thin_evidence warns when more than this share of the presented slides cite nothing.
THIN_EVIDENCE_SHARE = 0.5
#: A deck built from a prompt alone, or a prompt and documents with very little text, is a SKETCH (ADR 0028,
#: DECK-CRAFT-PLAN 5.1): at most SKETCH_MAX_SLIDES presented, and its cover says so. Data, not code: a prompt-only
#: tier is always a sketch; ``prompt+documents`` is one when the documents hold under SKETCH_DOC_CHARS characters
#: in all (about one page of text: a note, not a pack). Napkin defaults, not sourced figures.
#: Owner decision 2026-12-05 (RESERVE), revised the same day: a pitch AIMS at PRESENT_MAX presented slides (the cover and each mandatory
#: requirement's slide counted) and NEVER presents more than PRESENT_CEILING, whatever is asked. When the slides that cannot move (the
#: cover, a mandatory requirement's or a mandated message's only slide, a scored criterion's only answer, the routes the brief asks for,
#: the story's spine) need more than the target, the build goes past it up to the ceiling and says why (meta.present). A request's
#: max_slides (at least PRESENT_ASK_MIN; above the ceiling it is held to the ceiling, with a note) or the person's own words ("a 12-slide
#: deck") move the target; a limit the buyer, the brief or a document states, and a type whose length is a hard rule, stays a lower
#: ceiling. What would have been backup slides is kept as data (deck["reserve"], reserve.json) and one is built on request. A sketch's
#: cap is the same target.
PRESENT_MAX = 10
PRESENT_CEILING = 15
PRESENT_ASK_MIN = 3
SKETCH_MAX_SLIDES = PRESENT_MAX
SKETCH_DOC_CHARS = 1500
#: The fixed label a sketch's cover carries (a small fixed label like DRAFT: no input words, no invention).
SKETCH_LABEL = "SKETCH · built from a short prompt: to check and extend before use"

#: A stated limit on the presentation, read from the prompt, answers, brief and documents (assemble.stated_limit).
#: A presentation of N minutes is held to N // MINUTES_PER_SLIDE slides (the pitch rule of thumb: about two minutes
#: a slide) and never fewer than MIN_STATED_SLIDES; a limit outside LIMIT_BOUNDS slides is read as not a deck limit.
MINUTES_PER_SLIDE = 2
MIN_STATED_SLIDES = 5
LIMIT_BOUNDS = (3, 60)
#: When a deck is held to a limit below its length, these slide types leave the presented story for the backup first,
#: in this order, one at a time (the last of a type first); a type not listed here is never moved (the response map, the
#: team, the money, the insight, the idea and the real question are not here, nor are routes the client asked to see; the
#: last three are a last resort; so are competition, measurement_plan and risks at the very end). Nothing is reworded.
TRIM_ORDER = ("process", "guardrails", "timeline", "innovation", "chart", "execution", "channel_roles", "upside", "gtm", "product",
              "credentials", "audience", "competition", "measurement_plan", "measurement", "risks")
#: finish fixes (FINISH): the same moves, but the audience, the alternatives and the work hold their places longest and the plan's
#: measurement and risks go before them (the decks the blind review preferred showed a person and a scripted piece in their first ten).
TRIM_ORDER_FINISH = ("process", "guardrails", "timeline", "innovation", "channel_roles", "upside", "gtm", "product", "credentials",
                     "measurement_plan", "chart", "measurement", "risks", "competition", "execution", "audience")

#: List prices in USD per million tokens, (input, output), read from the ONE price table every tool shares (engine/prices.json):
#: Opus 5.5 4/20, Sonnet 5.5 2/10, Haiku 4.5 1/5 (it was priced as Opus before 19 Nov 2026), and the rest. An ESTIMATE from tokens
#: (stages._call). A real usd the transport provides wins. This dict is a read-only view; change prices.json.
def _price_table():
    import sys as _s   # noqa: PLC0415
    from pathlib import Path as _P   # noqa: PLC0415
    eng = str(_P(__file__).resolve().parents[1])
    if eng not in _s.path:
        _s.path.append(eng)   # engine/ holds price_table.py beside deck/
    import price_table as _pt   # noqa: PLC0415
    return _pt


_PRICES = _price_table()
PRICE_PER_MTOK = {m: (float(r[0]), float(r[1])) for m, r in _PRICES.table()["models"].items()}
USD_BASIS = ("estimate: tokens x list price (engine/prices.json, one table for every tool), cache reads at each model's listed price "
             "and writes at 1.25x input; an unlisted model at Opus 5.5's price; not a billed amount")


def estimate_usd(model: str, tokens_in: int, tokens_out: int, cache_read: int = 0, cache_creation: int = 0) -> float:
    """Estimated dollars for one model's tokens at the shared price table (engine/price_table.py). ``tokens_in`` is the uncached input;
    cache reads are priced at the model's listed cache-read price and writes at 1.25x its input price. ``model`` may name several (a comma
    list from a summed stage): the dearest one prices the lot, so an estimate is never low. A model not in the table (or no model named,
    when there are tokens) is priced as Opus 5.5 (prices.json ``unlisted_as``), never $0: a new model must not look free."""
    return round(_PRICES.usd(model, tokens_in, tokens_out, cache_read, cache_creation), 4)


#: Slide types that cannot be written well without a kind of evidence, and what to say when it is missing
#: (intake.gap_report). ``need`` names a test in intake.HAS: figure, audience, competitor, budget.
SLIDE_EVIDENCE = {
    "agency": {
        "measurement": ("figure", "no figure to measure against: nothing in the prompt, documents, brief or research states one"),
        "chart": ("figure", "no figure to chart: nothing in the inputs states one"),
        "audience": ("audience", "no audience evidence: the audience is empty or only proposed"),
        "insight": ("audience", "no audience evidence to ground an insight"),
        "channel_roles": ("budget", "no budget or scope given to size the channels against"),
        "investment": ("budget", "no budget given"),
    },
    "investor": {
        "traction": ("figure", "no traction figure in the inputs"),
        "market": ("figure", "no market figure in the inputs"),
        "financials": ("figure", "no financial figure in the inputs"),
        "competition": ("competitor", "no competitor evidence in the inputs"),
        "ask": ("budget", "no amount or use of funds in the inputs"),
    },
}

#: Parts a model must never invent (Sai's rule, kickoff §3): rendered as labelled placeholders. Never invented, not
#: never filled: the person's own answers to the supply cards (intake.SUPPLY_CARDS, cited answer:<qid>) and their attached
#: documents, traced to a doc ref, fill them (assemble._fill_human_only; ADR 0023, 0028).
HUMAN_ONLY_TYPES = ("team", "credentials", "investment", "next_step")

PLACEHOLDER_PREFIX = "Proposed (not given by the client):"
#: The ask a labelled placeholder ends with: the build writes "To confirm:", and the clean export (export_clean.unlabel) reads it to the room as
#: "To settle:" (UAT golden run 2026-11-29: validate knew only the first, so every To supply card of a cloud build was an error).
PLACEHOLDER_ASKS = ("To confirm:", "To settle:")


def labelled_placeholder(text) -> bool:
    """A person's card as the build labels it: the placeholder prefix and its ask, in the build's words or the clean export's."""
    t = str(text or "")
    return t.startswith(PLACEHOLDER_PREFIX) and any(a in t for a in PLACEHOLDER_ASKS)


def unresolved_line(text) -> bool:
    """A cover line that is still a stand-in: the labelled placeholder (``PLACEHOLDER_PREFIX``) or any text holding a bracketed blank such as
    ``[Agency]`` or ``[presenter and date]``. Such a line is a to-do for the agency, not a word for the room."""
    import re
    t = str(text or "").strip()
    return bool(t) and (t.startswith(PLACEHOLDER_PREFIX) or bool(re.search(r"\[[^\]\n]{2,60}\]", t)))


#: Who a render is for. ``review`` shows agency notes, marked as such; ``client`` drops blocks
#: marked ``internal`` and fails the gate on any text below (validate: internal_leak).
AUDIENCES = ("review", "client")

#: Text that must never reach a client: pipeline ids, stand-in and gate labels, open items.
INTERNAL_PATTERNS = (
    (r"\b(?:t|r|fi|f|d|src)_[A-Za-z0-9_]{3,}\b", "an internal id"),
    (r"\b(?:brief|req|doc|prompt|answer|calc):[A-Za-z0-9_][A-Za-z0-9_.#\-]*", "an evidence id"),
    (r"STAND-IN", "a stand-in label"),
    (r"\bGate \d\b", "a pipeline gate"),
    (r"(?i)\bto confirm\b", "an open 'to confirm'"),
    (r"\[Agency\]", "the agency name placeholder"),
)

#: What an illustrative quote says under itself (a quote with no ref is never shown as a verbatim).
ILLUSTRATIVE_QUOTE = "Illustrative line, not a verbatim."

#: The insight slide built from three candidate insights (DECK-CRAFT-PLAN 3.3): the truth is the deck's own claim, said
#: in three lines (people..., but..., so...), with the evidence beside it as supporting lines. Two fixed labels say what the
#: truth rests on; they hold no input words (like ILLUSTRATIVE_QUOTE and the DRAFT mark).
INSIGHT_LABEL = "Our insight, drawn from the evidence below."
INSIGHT_LABEL_NOTES = "Our insight, drawn from the evidence in the notes."   # deck-less-text: the evidence lines moved to the notes (less_text.shown)
INSIGHT_LABEL_UNSOURCED = "Our insight: a proposal, with no input behind it yet."
#: The four yes/no tests the insight judge answers per candidate, and the answer that passes each. ``generic`` asks whether
#: the line could be said about any client in the category (yes fails it); the others pass on yes. A paraphrase that holds
#: a number, or reads as "X% of people do Y", fails the candidate whatever the tests say (assemble.judge_verdicts).
INSIGHT_TESTS = {"generic": "no", "human_tension": "yes", "specific": "yes", "follows": "yes"}
#: What marks a tension (the second line) and an implication (the third line) of the three-line form (validate: insight_shape).
TENSION_WORDS = r"\b(?:but|yet|while|even though|still|instead)\b"
IMPLICATION_START = r"^\s*(?:so|which means)\b"
#: The idea statement's word limit is its slide's budget (SLIDE_TYPES["idea"]); more than this many channel words reads as a channel list.
IDEA_MAX_CHANNEL_WORDS = 1

#: Scored-criterion concepts -> slide types that answer them (validate: criteria_map), in match
#: order. ``mention``: such a slide must also say that word, for concepts a slide type does not
#: carry by itself. ``only``: a part naming it is about that alone (a team part that lists "media
#: planning resources" is about people, not media). "innovation" has no slide type yet, so it is
#: always reported until one is added.
CRITERIA_HOME = (
    # (pattern, home slide types, mention, only)
    (r"team|personnel|organogram|\bCVs?\b", ("team",), None, True),
    (r"price|hourly rates|added value", ("investment",), None, True),
    (r"objectives?|outcomes", ("brief_restated", "measurement"), None, False),
    (r"communications challenges|environment", ("real_question", "chart"), None, False),
    (r"audience|segmentation|targeting", ("audience",), None, False),
    (r"insight", ("insight",), None, False),
    (r"campaign strategy", ("real_question", "proposition"), None, False),
    (r"creative development|creative process|messaging", ("proposition", "idea"), None, False),
    (r"platform", ("idea",), None, False),
    (r"media planning|buying|optimisation", ("channel_roles",), None, False),
    (r"measurement|reporting|evaluation", ("measurement", "measurement_plan"), None, False),
    (r"innovation", ("innovation",), None, False),
    (r"responsible|sensitive", ("guardrails",), None, False),
    (r"accessib", ("guardrails", "execution", "channel_roles"), "accessib", False),
)

def moved_map(s: dict, audience: str = "review") -> dict:
    """``{block index: None (the whole block) | set of item indexes}`` moved to the notes by the layout plan (``layout.fit.moved``).
    The blocks themselves are never edited: the plan only overlays what it moved, so the deck's words, claims and order are unchanged.
    An overlay whose ``blocks_sha`` no longer matches the slide's words is stale and ignored (contract 3.3 rule 4)."""
    lay = s.get("layout") or {}
    moved = ((lay.get("fit") or {}).get("moved")) or []
    if not moved:
        return {}
    if lay.get("blocks_sha") and lay["blocks_sha"] != blocks_sha(s, audience):
        return {}
    out: dict = {}
    for m in moved:
        bi, it = m.get("block"), m.get("item")
        if it is None:
            out[bi] = None
        elif out.get(bi, set()) is not None:
            out.setdefault(bi, set()).add(it)
    return out


def production_made(s: dict) -> bool:
    """True for an execution slide holding a finished picture from Production. Its picture is the slide: the line saying which half of the
    insight it dramatises is the agency's reasoning, not the room's (and it kept the picture column too full to hold the picture), so it goes to
    the notes (``answer_notes``). The words stay in the deck's data."""
    return s.get("type") == "execution" and any(
        isinstance(v, dict) and (v.get("image") or {}).get("status") in ("made", "flagged") and ((v.get("image") or {}).get("from") or {}).get("kind") == "production"
        for v in (s.get("slots") or {}).values())


def answer_notes(s: dict) -> str:
    """The reasoning lines ``production_made`` keeps off the slide, as a note; '' when none."""
    if not production_made(s):
        return ""
    got = [str(b["answer"]) for b in s.get("blocks") or [] if b.get("kind") == "copy" and b.get("answer")]
    return ("What it dramatises:\n" + "\n".join(got)) if got else ""


def _shown(s: dict, audience: str, moved: dict) -> list:
    out = []
    for bi, b in enumerate(s["blocks"]):
        if bi in moved and moved[bi] is None:
            continue
        if b.get("internal"):
            if audience == "client" or FINISH:   # finish fixes: an agency note never sits on a slide; review_lines puts it in the notes
                continue
            b = {**b, "text": "Internal note: " + str(b.get("text", ""))}
        if bi in moved and isinstance(b.get("items"), list):
            b = {**b, "items": [i for k, i in enumerate(b["items"]) if k not in moved[bi]]}
        if b.get("kind") == "copy" and b.get("answer") and production_made(s):   # the reasoning line of an execution that shows Production's picture: in the notes, never on the slide
            b = {**b, "answer": ""}
        out.append(b)
        if b["kind"] == "quote" and not b.get("refs") and str(b.get("text", "")).strip():
            out.append({"kind": "small", "text": ILLUSTRATIVE_QUOTE, "basis": "meta"})
    return out


def shown_blocks(s: dict, audience: str = "review") -> list:
    """The blocks a slide shows to an audience: internal notes dropped for a client and labelled
    for a review; an unsourced (illustrative) quote followed by its label; the items the layout plan moved to the
    notes (``layout.fit.moved``) left out. Shared by renderers, validate and the plan itself."""
    return _shown(s, audience, moved_map(s, audience))


def review_lines(s: dict, audience: str = "review", failed=None) -> list:
    """finish fixes: what the agency needs to see about a slide that must never be printed ON it, as speaker-notes lines (pptx and html
    alike): the checks that failed on it, its internal notes and its picture prompt. A client file carries none of them. Empty with
    FINISH off (the old renders printed them on the slide) or with nothing to say."""
    if not FINISH or audience == "client":
        return []
    out = []
    if failed:
        out.append("Check failed (review only, never on the slide): " + ", ".join(sorted(set(failed))))
    out += ["Internal note: " + str(b.get("text", "")).strip() for b in s.get("blocks") or [] if b.get("internal") and str(b.get("text", "")).strip()]
    vis = s.get("visual") or {}
    if vis.get("kind") == "image_prompt" and str(vis.get("prompt") or "").strip():
        out.append(f"Image prompt ({vis.get('status', 'illustrative')}): {vis['prompt']}")
    return out


def blocks_sha(s: dict, audience: str = "review") -> str:
    """First 12 hex of the SHA-256 of the canonical JSON of ``[title, shown blocks]`` with nothing moved (contract 3.3 rule 4)."""
    import hashlib
    import json
    blocks = _shown(s, audience, {})
    return hashlib.sha256(json.dumps([s["title"], blocks], sort_keys=True, ensure_ascii=False, default=str).encode()).hexdigest()[:12]


#: Channel words in an execution's title -> the frame its copy is shown in (render_web) and the
#: copy limits it is held to (validate: copy_spec).
FRAMES = (("phone", ("social", "instagram", "tiktok", "snapchat", "stories", "reels")),
          ("search", ("search",)), ("audio", ("audio", "radio", "podcast", "spotify")),
          ("poster", ("outdoor", "ooh", "out of home", "out-of-home", "billboard", "poster", "transit", "6-sheet", "six-sheet", "48-sheet", "96-sheet", "roadside")))


def frame_for(title: str) -> str | None:
    """The channel frame for an execution, from its title (None: no frame, no channel limits)."""
    t = title.lower()
    return next((f for f, words in FRAMES if any(w in t for w in words)), None)


#: Copy limits per frame. Search: Google Ads responsive search ads show headlines of up to 30
#: characters and descriptions of up to 90 (a platform limit). Poster and audio: agency rules of
#: thumb, not sourced figures (a line read whole at distance; about 2.5 spoken words a second).
COPY_LIMITS = {"search_headline_chars": 30, "search_chars": 90, "poster_words": 7, "audio_words_per_sec": 2.5}

#: Budget spread (validate: budget_spread). An agency rule of thumb, not a sourced figure: under
#: SMALL_BUDGET_EUR (gross) more than MAX_PAID_CHANNELS paid channels spreads too thin to work.
#: Channel-role rows naming donated space, organic, the client's own team, or an option "if budget
#: allows" are not in the core paid plan.
SMALL_BUDGET_EUR = 250_000
MAX_PAID_CHANNELS = 3
UNPAID_CHANNEL = r"(?i)donated|charity-rate|organic|own team|in-house|if budget allows|optional"


#: Deck formats. ``pitch`` (default): the agency pitch, a presented story of at most PITCH_MAX
#: slides (about two minutes each, inside a 30-minute core of an hour's slot), then an Appendix
#: divider and the backup. ``full``: every slide in story order, for a leave-behind or as the
#: basis of a written response.
FORMATS = ("pitch", "full")
PITCH_MAX = 18
#: In a pitch these go behind the divider: the brief read back, the client's own criteria map, the
#: routes not chosen, process and the open questions. Only the first chart and PITCH_EXECUTIONS executions are
#: presented; an execution marked optional goes to the appendix first.
PITCH_APPENDIX_TYPES = ("brief_restated", "scoring", "territory", "territory_choice", "process", "questions", "conflicts")
#: Charts presented in a pitch: the first, plus any the fit judge found supported, up to this many.
PITCH_CHARTS = 2
#: Slide types whose titles are labels by convention (a channel, a territory name, the line itself).
LABEL_TITLE_TYPES = ("title", "idea", "execution", "territory", "appendix", "requirement_trace", "appendix_sources")
PITCH_EXECUTIONS = 3
#: A deck spun off from a Production project presents up to this many executions its finals can fill (key visual, out of home, packshot, storyboard).
PITCH_PRODUCTION_EXECUTIONS = 4
OPTIONAL = r"(?i)\bif budget allows\b|\boptional\b"
#: Pairs merged into one presented slide in a pitch: (kept, merged into it, the merged title).
PITCH_MERGES = (("team", "credentials", "The team you would work with, and work like this we have done"),
                ("investment", "next_step", "Investment, and what we would like to agree today"))
#: deck-look step 5 (``LOOK_V3`` only): merges in the title-None mode. The kept slide keeps its own title verbatim; the absorbed
#: slide's title becomes the heading of its first headless block (else it goes to the kept slide's notes), so no title is said twice
#: and none is written. channel_roles takes the first PRESENTED execution (assemble._shown_executions): 'how it runs';
#: measurement takes guardrails: 'how we will know'.
PITCH_MERGES_V3 = (("channel_roles", "execution", None),
                   ("measurement", "guardrails", None))
#: deck-look step 5 (``LOOK_V3`` only): a pitch with no stated limit aims at PITCH_TARGET presented slides (Sai: "the sweet slide size
#: is 10"). A SOFT target: only the cheap moves run to reach it (assemble._to_target: unfilled placeholders to the 'To supply' part,
#: then thin slides), nothing is trimmed, reworded or dropped. PITCH_CAP (and a type's length.cap) now holds since UAT round 4 F29
#: (assemble._to_cap: folds, then moves behind the divider; the spine, asked-for routes and presented executions never move, so a
#: story of only those may still run past it and validate's pitch_cap warns). Before that it was ADVISORY only: asked-for
#: routes and PITCH_EXECUTIONS executions may rightly give 13-14, and no gate withholds a deck for its length. Agency pitches that
#: run longer: set DECK_PITCH_TARGET (and DECK_PITCH_CAP) for a run, or change these two numbers. A stated limit always wins.
def _env_count(name: str, default: int, lo: int = 3, hi: int = 60, warn: bool = True) -> int:
    """A whole number of slides from the environment, ``lo`` to ``hi``; anything else (not a number, 0, negative, absurd) falls back to
    ``default`` with a warning on stderr. Read at import, so a bad value must never crash the engine, flag on or off."""
    raw = (os.environ.get(name) or "").strip()
    if not raw:
        return default
    try:
        n = int(raw)
    except ValueError:
        n = None
    if n is None or not lo <= n <= hi:
        import sys   # noqa: PLC0415
        if warn:
            print(f"deck: {name}={raw!r} is not a slide count from {lo} to {hi}; using {default}", file=sys.stderr)
        return default
    return n


#: deck-types: with spec.RECIPES (and LOOK_V3) on, a type's recipe (profiles.recipe: length.target / cap) replaces these two for that
#: type; they stay the default for a type with none, and the env values still win for a run.
PITCH_TARGET = _env_count("DECK_PITCH_TARGET", 10)
PITCH_CAP = _env_count("DECK_PITCH_CAP", 12)
#: Slide types the length target never moves (design.length): the story's spine and the ask.
TARGET_KEEPS = ("title", "objective", "real_question", "insight", "idea", "investment", "next_step", "ask", "close", "proposition", "audience",
                "person_beat")   # deck-beat-editor (owner 2026-11-25): a beat the person added is never moved, even past the cap
#: deck-look (fix 2, said once): the notes line that keeps a sentence a presented slide would have said a second time (an idea titled
#: with the line the proposition already said, a piece's copy that is that line). Engine words; the sentence itself is kept verbatim.
SAID_ONCE_NOTE = "Said once, on slide {n}:"
#: The title and text of the divider that opens the appendix's 'To supply' part (engine words, like the Appendix divider's).
TO_SUPPLY_TITLE = "To supply"
TO_SUPPLY_TEXT = "Slides that wait for what only a person can give: fill them and they return to the story."
#: deck-look step 6 (Q13): the on-screen word windows by role, title included, ADVISORY (validate: role_words, a warning). A statement slide says one
#: thing (10-35 words), an argument slide makes its case (35-70). Never met by repeating a sentence or by words a layout asks for:
#: a shortfall names the brief field that would fill it.
ROLE_WINDOWS = {"statement": (10, 35), "argument": (35, 70)}
ROLE_OF_TYPE = {"title": "statement", "real_question": "statement", "person_beat": "statement", "idea": "statement", "investment": "statement", "close": "statement",
                "objective": "argument", "insight": "argument", "audience": "argument", "proposition": "argument", "territory": "argument",
                "channel_roles": "argument", "measurement": "argument"}


def norm_text(t) -> str:
    """Lower-case words only, single-spaced: the one form message lines and slides are compared in."""
    import re
    return re.sub(r"\s+", " ", re.sub(r"[^\w\s]", " ", str(t).lower())).strip()


def message_parts(line: str) -> list:
    """The substance of a mandated message's line: split by line, ' / ' and sentence; annotations in
    brackets and speaker labels (DECLAN:) dropped; parts of three words or more, in norm_text form."""
    import re
    raw = re.split(r"\s/\s|\n|(?<=[.!?:])\s+", re.sub(r"\([^)]*\)", " ", str(line)))
    parts = [norm_text(re.sub(r"^\s*[A-Za-z][A-Za-z ]{0,29}:\s*", "", x)) for x in raw]
    return [x for x in parts if len(x.split()) >= 3]


#: Deck kinds: an agency's response to a client brief, or a company's investor (seed) pitch.
KINDS = ("agency", "investor")
INVESTOR_TYPES = ("objective", "problem", "why_now", "solution", "product", "market", "business_model", "traction", "what_we_know",
                  "competition", "gtm", "financials", "upside", "founders", "ask", "risks", "close")
#: A brief mandatory -> the investor slide types that answer it (first pattern that matches).
INVESTOR_HOME = ((r"market|sizing|tam\b|cagr", ("market",)), (r"business model|revenue mechanic|pricing", ("business_model",)),
                 (r"competit|white space|positioning", ("competition",)), (r"use[- ]of[- ]funds|raise|round|runway", ("ask",)),
                 (r"team|founder|credential", ("founders",)), (r"risk", ("risks",)),
                 (r"truthful|misleading|guarantee|promise|forward-looking", ("risks", "financials")),
                 (r"traction|proof|evidence", ("traction",)), (r"product|demo", ("product",)), (r"problem", ("problem",)))


#: Every validator check (validate.run), by name: a profile's ``strict`` map may name only these.
CHECKS = ("numbers_trace", "numbers_uncited", "unverified_fig", "rejected_used", "proposed_used", "unknown_ref", "bare_claim",
          "word_budget", "empty_slot", "placeholder", "requirement_map", "banned_phrase", "watch_word", "message_carried",
          "action_title", "repeated_line", "copy_number", "pitch_length", "rule_broken", "source_required", "internal_leak",
          "quote_source", "criteria_map", "imagery", "copy_spec", "budget_spread", "thin_evidence", "claim_fit", "objective_quant",
          "insight_shape", "idea_single", "chain_links", "weight_share", "image_missing", "image_unapproved", "image_flagged",
          "image_rights", "style_pack_held", "pitch_cap", "role_words", "notes_unread", "code_leak", "proposition_line",
          "proposition_copied", "work_in_first_ten", "lean_words", "paragraph", "title_words")

#: Deck types (profiles/<id>.yaml, deck.profiles): what a deck is for decides its spine, stages, strictness and guidance.
#: ``DEFAULT_TYPE`` is what a skipped type question falls back to.
DECK_TYPES = ("agency_pitch", "tender_response", "investor_seed", "credentials", "creative_work")
DEFAULT_TYPE = "agency_pitch"
#: deck-types: types that joined with the recipes. They always load and build (``--kind`` / ``--type``, a document's pick), but the q_deck_type
#: card, the inference and a typed answer offer them only with spec.RECIPES and LOOK_V3 on (profiles.offered), so a flag-off build is byte-identical.
RECIPE_ONLY_TYPES = ("creative_work",)

#: The red team (stage red_team, DECK-CRAFT-PLAN 4.2): the most objections kept, the kinds of objection it may raise, and the
#: change each may suggest. Only ``wording`` and ``order`` on an existing presented slide are ever applied by code.
RED_TEAM_MAX = 6
RED_TEAM_KINDS = ("ask_unanswered", "objective_unclear", "claim_unsupported", "risk_unaddressed", "price_unclear")
RED_TEAM_CHANGES = ("wording", "order", "placeholder", "ask")
#: Slide types a red-team order change never moves (the cover and the objective stay where the build put them).
RED_TEAM_FIXED = ("title", "objective")


#: Tender written answers, one model call per scored criterion (DECK-CRAFT-PLAN item 9, NAPKIN-EDGE 3 and its weight-aware
#: allocation). A criterion's word budget is its weight's share of ANSWER_WORDS_TOTAL (a Napkin default, not a sourced figure),
#: never under ANSWER_WORDS_MIN, and never past the buyer's own page or word limit for it (WORDS_PER_PAGE turns pages into words).
ANSWER_WORDS_TOTAL = 600
ANSWER_WORDS_MIN = 40
WORDS_PER_PAGE = 450
#: weight_share (validate): a criterion holding at least this share of the total weight is "heavily weighted", and is warned
#: when its share of the presented words falls under WEIGHT_SHARE_FLOOR of its weight share (under half).
HEAVY_WEIGHT_SHARE = 0.25
WEIGHT_SHARE_FLOOR = 0.5
#: In a pitch, a slide of a type that answers a scored criterion which has a written answer (a ``criterion_answer`` slide) goes behind the
#: Appendix divider, because the answer is that criterion's presented slide (the derived deck). These types always stay presented.
ANSWER_KEEPS = ("title", "scoring", "objective", "criterion_answer", "appendix", "next_step")


# --------------------------------------------------------------------------------------------------------------------
# The visual contract (docs/contracts/deck-visuals.md, ADR 0036): the closed sets that layouts, slots, pictures, themes and
# issues share. Each is repeated as an enum in engine/deck/deck.schema.json, app/templates/deck-maker/schema.json or one of
# engine/deck/schemas/*.schema.json, and tests/test_visual_contract.py fails when a tuple and its enum differ. Nothing in the
# engine reads them yet: they are the vocabulary the later features (layout library, frames, repair loop, image step) build on.
# --------------------------------------------------------------------------------------------------------------------

#: Every block kind a slide may carry. ``stats`` is written by ``assemble.build_investor`` and was missing from the schema's enum.
BLOCK_KINDS = ("text", "small", "statement", "quote", "callout", "card", "bullets", "table", "kv", "fromto", "steps", "chart",
               "sketch", "copy", "stats")

#: The 17 layouts ``render_pptx.choose_layout`` returns today, then the eight that arrive with pictures. ``flow`` is reserved:
#: no library layout, the earlier single-column flow. A layout id is a pattern in the schema, not an enum: the library's load
#: check closes the list, so a new layout needs no schema edit.
LAYOUT_IDS = ("cover", "emphasis_bar", "objective_panel", "risk_cards", "comparison_grid", "chart", "execution", "territory",
              "placeholder_card", "quote_cards", "comparison", "big_number", "kpi_row", "role_grid", "timeline_strip",
              "native_table", "cards",
              "cover_image", "section", "image_text", "image_left", "full_bleed_statement", "frames_strip", "image_grid",
              "execution_visual",
              # the 11 text layouts and the close that arrive with the library (deck-layout-library)
              "close", "big_statement", "quote_full", "cards_split", "text_columns", "placeholder_split", "chart_full",
              "timeline_rows", "execution_stack", "territory_wide", "people_cards")
#: The tests a layout file's ``when.test`` may name; each is a function of the same name in layouts.py (and has a unit test).
LAYOUT_TESTS = ("has_target_figure", "has_human_item", "compare_table", "role_rows", "image_ready", "points_2_3", "rows_aside", "bleed_ready",
                "steps_3_6", "timed_3_8", "matrix_sourced", "journey_3_5", "points_3_6", "points_2_8", "one_statement")
#: deck-look steps 3-5: the layouts that exist only under ``LOOK_V3`` (``layouts/v3``; the same folder may also rework a layout
#: of LAYOUT_IDS, such as ``close``). With the flag off the library is the 36 above, byte for byte. rows_aside (step 5) holds a
#: merged slide: the kept slide's table as hairline rows, the absorbed slide's blocks in a column beside them.
#: cover_bleed (step 7) sets the cover's words on its picture, on the zone images.text_zone measured (full_bleed_statement is reworked the same way).
LAYOUT_IDS_V3 = ("statement_points", "reframe", "shift_line", "picture_column", "rows_aside", "cover_bleed")
#: deck-graphics (features/deck-graphics.clan): the diagram layouts and the grid of points, only under ``spec.GRAPHICS`` (``layouts/graphics``;
#: the same folder reworks timeline_strip as an equally spaced strip). With the flag off the library is unchanged.
LAYOUT_IDS_GRAPHICS = ("process_chevrons", "matrix_2x2", "journey_row", "grid_points")
#: deck-looks (design 10 Dec 2026, step 4): the designed text layouts, laid over the library with the graphics (``layouts/graphics``) under
#: ``spec.GRAPHICS`` only: numbered points under accent markers (an icon or a number) and one statement set large (deck/designed.py).
LAYOUT_IDS_DESIGNED = ("numbered_points", "statement_quote")
#: deck-look: a statement set in capitals only when it is at most this many characters (and two lines); sentence case beyond (Q10).
CAPS_MAX_CHARS = 40
#: deck-look q_no_hole (design.checklist): the largest empty rectangle of a presented content slide, as a share of the slide, on a
#: 96 x 54 cell grid of the page render inside 3-97% x and 3-90% y. Above HOLE_GATE is the gate value (advisory in this slice);
#: above HOLE_ADVISORY is advisory. Gamma's Lumen deck: median 6.6%, max 17%; ours before the look: median 19.4%, max 57.9%.
HOLE_GATE, HOLE_ADVISORY = 0.20, 0.12
#: The eight look changes of deck-layout-library (cover 64 pt, a stamped title size and a fixed title box per layout, 48-character
#: lines, switch before relaxed, picture and close layouts rule-picked). Off while the library lands without a look change; on at the look commit.
LOOK_V2 = True
#: The feature switches below are ON by default (Sai, 19 Nov 2026: "I want all features on"). Each turns off for a run with ``=0``
#: (``0``, ``false``, ``no`` or ``off``); unset, empty or any other value is on. The "16:9 byte-identical with the flags off" guarantee of
#: the earlier slices now holds with the flags set to 0 explicitly (DECK_LOOK_V3=0 DECK_RECIPES=0 DECK_GRAPHICS=0), the old look.
_FLAG_OFF = ("0", "false", "no", "off")


def flag_on(name: str) -> bool:
    """A feature switch read from the environment: on unless set to 0 / false / no / off."""
    return os.environ.get(name, "").strip().lower() not in _FLAG_OFF


def _flag_asked(name: str) -> bool:
    """True when the switch was set to an on value by hand (not merely left unset): only then is a needs-LOOK_V3 warning worth printing."""
    v = os.environ.get(name)
    return v is not None and v.strip() != "" and v.strip().lower() not in _FLAG_OFF


#: deck-look (Gamma-grade look), steps 1-2: Archivo + Source Sans 3 (measured widths, fit under the fallback font's width too),
#: a section band and 0.75 pt hairlines instead of the accent tick and edge stripes, ink figures. ON by default; DECK_LOOK_V3=0 draws the
#: old look (Cambria + Calibri), byte-identical to the builds before the look.
LOOK_V3 = flag_on("DECK_LOOK_V3")
#: deck-types (features/deck-types.clan): a deck type is a full recipe (profiles/<id>.yaml ``recipe`` and ``length.target / cap``,
#: resolved once by profiles.recipe). Read only when LOOK_V3 is on too (profiles.recipes_on). ON by default; DECK_RECIPES=0 turns it off
#: and every reader then uses the constants above (a build is byte-identical to one before the recipes).
RECIPES = flag_on("DECK_RECIPES")
#: deck-graphics (features/deck-graphics.clan): icons, charts, diagrams and execution mock-ups drawn as native shapes, only together with
#: LOOK_V3 (off with a warning when asked for by hand without it). ON by default; DECK_GRAPHICS=0 turns it off: nothing in graphics.py is
#: read and the vendored icons are never loaded.
GRAPHICS = flag_on("DECK_GRAPHICS") and LOOK_V3
#: deck-looks (owner, 10 Dec 2026): stage v, Claude (Haiku) choosing each presented slide's graphic and animation, drawn by code
#: (deck/designed.py). Read only with GRAPHICS on and a live build; ON by default; DECK_GRAPHICS_PICK=0 turns it off (the keyword rules).
GRAPHICS_PICK = flag_on("DECK_GRAPHICS_PICK")


def pptx_animate() -> str | None:
    """deck-looks (owner, 10 Dec 2026): the PowerPoint's native entrance animations when a build names none (--animate): each point or block
    fades in on a click, the title with the slide (render_pptx._animate: a fade per build step, one style per deck), so they play in
    PowerPoint and Keynote and Google Slides ignores them. DECK_PPTX_ANIMATE=auto plays them on their own; 0 / off writes none."""
    v = os.environ.get("DECK_PPTX_ANIMATE", "").strip().lower()
    if v in _FLAG_OFF:
        return None
    return "auto" if v == "auto" else "click"
if _flag_asked("DECK_GRAPHICS") and not LOOK_V3:
    import sys as _sys   # noqa: PLC0415
    print("deck: DECK_GRAPHICS=1 needs DECK_LOOK_V3 on (it is 0 for this run); graphics stay off for this run", file=_sys.stderr)
#: deck finish fixes (features/deck-repair-loop.clan, the blind review of 19 Nov 2026): nothing for the agency is printed on a slide (check
#: ids, internal notes, picture prompts and the sketch label go to the speaker notes), placeholder-only slides leave the presented story
#: for the 'To supply' part, a thought is said once, the title and objective state only what the brief states, evidence is in metric
#: units for a metric market, the fit ladder moves points to the notes before it overflows, and the proposition is checked against the
#: alternative the deck argues against. ON by default; DECK_FINISH=0 builds exactly as before (the test suite sets it to 0, like the three above).
FINISH = flag_on("DECK_FINISH")
#: deck brief gaps (the blind test on three weak real client briefs, 19 Nov 2026: decks built straight from the raw brief beat the
#: brief-research-deck pipeline 3 of 3, and no deck said what was wrong with the brief): the deck shows "What the brief doesn't tell us",
#: the top issues of the brief's ``brief_issues`` (brief_issues.py; on a prompt-only run the intake runs the same detection) as questions
#: for the client, in the presented story; a passage the brief tool suspects is another client's never becomes an objective on a slide;
#: the appendix lists "What we need from you". ON by default; DECK_BRIEF_GAPS=0 builds exactly as before (the suite sets it to 0).
BRIEF_GAPS = flag_on("DECK_BRIEF_GAPS")
#: deck pitch-ready (blind judging of decks from three real client briefs, 20 Nov 2026: evidence 3-5/10, take-to-pitch 3-6/10;
#: deck/pitch_ready.py): the evidence track's sourced figures on the insight, audience and proposition slides with a source tag, "to confirm"
#: only on an unverified figure, uncited market claims softened; a real cover (client and project or campaign, agency when known, month and
#: year, no placeholder); a small footer draft tag in place of the DRAFT banner (the list in the notes and an appendix slide); picture
#: prompts from the chosen territory and no empty frame; internal codes scrubbed from every shown text (validate and QA: code_leak, an
#: error). ON by default; DECK_PITCH_READY=0 builds exactly as before (the suite sets it to 0).
PITCH_READY = flag_on("DECK_PITCH_READY")
#: show the work (the European agency workflow report and round 3's adversarial review, 20 Nov 2026; deck/show_work.py): the presented
#: story follows agency order (cover, what the brief doesn't tell us, objective, insight, proposition, one routes slide with the
#: recommendation marked, the idea, the hero execution and one or two more, the ask); the idea and at least two executions are always in
#: the first ten (the trim honours that keep set and cuts setup slides first); stage b writes the single-minded proposition and the slide
#: never shows a fallback label (validate: proposition_line, an error). ON by default; DECK_SHOW_WORK=0 builds exactly as before (the
#: suite sets it to 0).
SHOW_WORK = flag_on("DECK_SHOW_WORK")
#: the picture plan (Claude outputs/pipeline-test/picture-plan.md; deck/scene.py, visuals/fit.py): 3 to 7 pictures a deck (cover, idea, the
#: hero execution, the audience and the insight when presented; 5 before deck-type-flows step 6); one scene brief per deck (market and its cue pack, the setting locked from the channels,
#: the category, the audience, the key visual, the nearest wrong places) and one scene card per slot from stage g, assembled literal first;
#: the scene lint's deny-lists replace the allow-list (brands, per-brief names and Confidential parts stay fail-closed, counts pass); a
#: refused card is re-asked once, then the slot has no picture (never a template); after generation a fit check (local Ollama, else Haiku;
#: never Gemini) asks whether the picture shows the idea in the setting, one retry, else drop; labels are Illustrative or Mock-up only,
#: never Flagged, and a flagged picture is never drawn. ON by default; DECK_PICTURE_PLAN=0 builds exactly as before (the suite sets it to 0).
PICTURE_PLAN = flag_on("DECK_PICTURE_PLAN")
#: the ten-slide target and the reserve (owner decision 2026-12-05; PRESENT_MAX, PRESENT_CEILING): a pitch aims at PRESENT_MAX slides and
#: never presents more than PRESENT_CEILING, the slides past the target and every backup slide are written as data (deck["reserve"]: id,
#: type, title, refs, why) rather than built behind an Appendix divider, a slide is built from the reserve on request (run_deck
#: --add-slide), and pitch_length is a warning past the target and an error past the ceiling. ON by default; DECK_RESERVE=0 builds exactly as before (the suite sets it to 0).
RESERVE = flag_on("DECK_RESERVE")
#: execution mock-ups in situ (round 4 blind judging: "the work is shown almost entirely as text"; deck/mockup.py): each presented
#: execution is drawn as the work where it runs, picked by its channel (a poster in a street, a billboard, a phone with a social post, a
#: shelf wobbler, a radio script card with a waveform, three or four storyboard frames), its headline and line typeset inside the ad, the
#: client label as the brand (a neutral placeholder when the label is a job id), the picture (Production final, else the execution's
#: generated scene card picture) filling the ad's visual area, else a typographic ad; labelled Mock-up; stage g gets a picture slot per
#: presented execution (7 a deck at most). 16:9 only. ON by default; DECK_MOCKUPS=0 builds exactly as before (the suite sets it to 0).
MOCKUPS = flag_on("DECK_MOCKUPS")
#: the straight-through run (owner decision 2026-12-05; deck/autopick.py): the person stops at the storyline only; at gate 2 the engine takes
#: the blind judge's first route and at gate 3 the idea stage d wrote, each recorded like an approval (by: engine, with the judge's own
#: reason) so the History says who chose and why, and the person can change the route or the idea later and rebuild from that step. A judge
#: with no clear pick (a tie, needs_human) or a gate the person has touched still stops. A request's ``stop_at_every_step: true`` holds all
#: three gates as before. ON by default; DECK_AUTOPICK=0 runs exactly as before (the suite sets it to 0).
AUTOPICK = flag_on("DECK_AUTOPICK")
#: The presented slide's title and the most issues it asks about (each a question for the client; the rest are in the appendix list).
BRIEF_GAPS_TITLE = "What the brief doesn't tell us"
BRIEF_GAPS_MAX = 5
#: The appendix list of what the client can give (the brief's questions, the decision date, the alternatives they weigh). Engine words.
CLIENT_ASKS_TITLE = "What we need from you"
CLIENT_ASKS_MAX = 8   # the list's cards layout holds eight; the rest are in its notes
#: Whether the run set the pitch length by env: the per-run override ranks above a recipe (design.schema.readers: env > recipe > default).
PITCH_LENGTH_FROM_ENV = {"target": _env_count("DECK_PITCH_TARGET", -1, warn=False) != -1, "cap": _env_count("DECK_PITCH_CAP", -1, warn=False) != -1}   # a bad value is not "from env"
#: Layouts deck-look has named but not yet built (features/deck-look.clan step 3; cover_bleed landed in step 7). A recipe may name one: it is accepted by the
#: profile check, listed as not built, and skipped at plan time (the next preference, then the general rules, take the slide) until
#: its file lands in layouts/ or layouts/v3/. Never drawn, never invented.
LAYOUT_IDS_PLANNED = ("statement_split", "grid_points")
#: The recipe's closed sets (design.schema.recipe). Sizes are deck-slide-size's canvas names (inert until that merges); title forms
#: select stage-e guidance and a title check (slice 4); ``generate`` narrows which picture slots are planned (slice 4).
RECIPE_SIZES = ("16:9", "4:3", "a4")
RECIPE_TITLE_FORMS = ("claim", "label", "criterion")
RECIPE_GENERATE = ("all", "cover", "none")
#: deck-slide-size (features/deck-slide-size.clan): the slide sizes (theme.CANVASES), 16:9 the default. Absence means 16:9 everywhere: the
#: size is stamped (deck.meta.preferences.size) only when a person, the document or a recipe gave one, and at 16:9 every renderer draws
#: exactly as before (the canvas map is an identity branch), so no flag is needed for 16:9 to stay byte-identical.
SLIDE_SIZES = ("16:9", "4:3", "a4")
SIZE_DEFAULT = "16:9"
#: The density a size implies when nobody chose one (Fable Q3): an A4 deck is a leave-behind and defaults to detailed. 4:3 keeps the format's.
SIZE_DENSITY_DEFAULTS = {"a4": "detailed"}
#: The density the bench builds each size at (Fable fix 1): 16:9 and A4 detailed (today's bench, and A4's default); 4:3 standard, the band a
#: presented 4:3 deck is read at (detailed at 72% of the width moves points to the notes on most content slides, which would measure the size).
BENCH_DENSITY = {"16:9": "detailed", "4:3": "standard", "a4": "detailed"}
#: The narrowest text column a two-column layout may draw at 4:3 or A4 (Fable fix 3), in inches: under it the layout raises NoFit and the plan's
#: switch rung takes its alternatives. cards_split's lead column is 42% of the content (3.58 in at 4:3), so its own minimum is 3.2 in (about 30
#: characters at 16 pt); placeholder_split's 45% side is 3.84 in. Other layouts keep the design's 3.6 in.
MIN_COLUMN_DEFAULT = 3.6
MIN_COLUMN_IN = {"cards_split": 3.2, "placeholder_split": 3.2}
#: The territory frames strip keeps four 16:9 frames in a row while each is this wide (16:9 2.86 in, A4 2.47); at 4:3 (2.07 in) frames_strip
#: raises NoFit and the plan takes its alternatives (image_text, territory): no new layout code (Fable).
MIN_STRIP_FRAME_IN = 2.4
#: The design's row minimums (design.reflow_rule.minimums): a KPI card and a comparison cell under these widths at 4:3 or A4 fail their
#: layout (render_pptx.Renderer.cells_fit) and the plan takes its alternatives (kpi_row: cards, cards_split; comparison: cards;
#: comparison_grid: native_table).
MIN_KPI_CARD_IN, MIN_COMPARE_CELL_IN = 1.8, 2.2
#: Words in a prompt or brief that say the deck will be printed: the intake asks the size only then, or for a leave-behind (Fable Q4).
PRINT_WORDS = ("print", "printed", "printing", "a4", "handout", "leave-behind", "leave behind", "4:3")
#: The most preferred layouts a recipe lists for one slide type.
RECIPE_MAX_PREFS = 3
#: deck-types slice 4: the stage e guidance lines each title form selects (appended to the type's own, profiles.title_guidance). ``claim`` is
#: today's titles and selects none (agency and investor runs replay); ``criterion`` is already the tender's own stage e line, so it adds none.
#: Code never rewrites a title: the form only says what the copy stage is asked for and which title check applies (validate action_title).
TITLE_FORM_GUIDANCE = {
    "claim": (),
    "label": ("Titles here are labels, not claims: a route's own name, the idea's own line, or a short name for what the slide shows. "
              "Keep a label a label; never stretch it into a sentence.",),
    "criterion": (),
}
#: deck-types slice 8 (the read format, 'Sent to be read'): nobody presents a leave-behind, so a point moved to the notes is unread. A
#: format full deck with at least this many points moved off a slide is warned (validate notes_unread), naming the slide and the count.
NOTES_UNREAD_MIN = 1
LAYOUT_FLOW = "flow"
LAYOUT_ID_PATTERN = r"^[a-z][a-z0-9_]{2,31}$"
#: 40 -> 48 (Q11, Fable): the look's layouts land beside the old; image_text and image_left are offer-only under the look and are
#: retired at the release after the look commit (dated in features/deck-look.clan), so the cap never becomes a habit.
LAYOUT_MAX = 48
LAYOUT_GROUPS = ("functional", "content")
LAYOUT_PURPOSES = ("title", "statement", "list", "compare", "data", "timeline", "image", "people")
LAYOUT_CHOSEN_BY = ("rule", "fit_ladder", "repair", "person")
FIT_RUNGS = ("as_is", "shrunk", "switched", "shortened", "split", "overflow_to_notes", "no_fit")

#: Slots: what a box holds, and the type role its text is set in (the names of ``theme.Scale`` sizes, see TYPE_ROLE_SCALE).
SLOT_KINDS = ("text", "list", "group", "stat", "table", "chart", "image", "copy")
TYPE_ROLES = ("display", "title", "lead", "body", "small", "caption")
TYPE_ROLE_SCALE = {"display": "display", "title": "title", "lead": "lead", "body": "body", "small": "small", "caption": "caption"}
CHART_TYPES = ("bar", "line", "stack", "big_number", "kpi_row")

#: Pictures (contract section 4).
IMAGE_KINDS = ("photo", "illustration", "frame", "screenshot", "logo")
IMAGE_STATUSES = ("empty", "planned", "made", "flagged", "approved", "rejected", "failed")
IMAGE_ASPECTS = ("16:9", "3:2", "4:3", "1:1", "4:5", "9:16")
IMAGE_FITS = ("cover", "contain")
IMAGE_SOURCES = ("territory_frame", "upload", "brand", "generated", "production", "panel")
IMAGE_RIGHTS = ("generated", "own", "licensed", "client_supplied", "reference_only")
IMAGE_MIMES = ("image/png", "image/jpeg", "image/webp", "image/svg+xml")
IMAGE_DECISIONS = ("approve", "replace", "remove")
#: Picture QA (qa_render). A picture below this many pixels per inch of the box it fills is soft; one whose drawn aspect differs
#: from its crop's by more than this fraction is stretched. 96 ppi is the screen floor for a slide shown full size.
PICTURE_MIN_PPI = 96
PICTURE_STRETCH_TOL = 0.01
#: The default label of a picture a person has not approved (ADR 0027): a fixed label, never a fact, no digit.
PICTURE_LABEL = "Illustrative"
#: deck-prod-assets (Q2): the fixed label of a Production Tool picture on a review render until approved, in place of PICTURE_LABEL. No digit.
PRODUCTION_LABEL = "Production"
#: deck-more-pictures (owner 2026-12-01): a Production picture flagged for a look is shown in a review with this word on its label, and left out
#: of a client render and a clean export (images.hold_flagged_for_export), never dropped silently.
CHECK_PICTURE = "Check this picture"
#: deck-more-pictures (decision 4): the slides the client's logo signs besides the cover (the pptx and the web close layouts).
CLOSE_LOGO_TYPES = ("close", "next_step")
#: deck-prod-assets (Q4, fix 8): what an unplaced Production picture with no stated licence says (image_rights, the held list, the picker).
RIGHTS_TO_SUPPLY = "Rights to supply"
#: deck-graphics slice 2 (Q6): the fixed label on every drawn execution frame, in every build (client builds too). No digit.
MOCKUP_LABEL = "Mock-up"
#: deck-graphics slice 2: the frames the deck draws from native shapes, and each one's default format (vendor/format-packs.json id) whose
#: aspect a generated or supplied picture takes. A Production size keeps its own format's aspect, whole and uncropped.
#: Words of the engine's own record (a null field) that a model may copy into a requirement: such a line is never a client's requirement.
_INTERNAL_WORDING = re.compile(r"\(\s*(?:the\s+)?field\s+(?:is\s+)?(?:null|empty|missing|none)\s*\)|\bfield is null\b", re.I)


def internal_wording(text: str) -> bool:
    """True when ``text`` carries the record's own wording ('field is null'): never shown on a slide."""
    return bool(_INTERNAL_WORDING.search(str(text or "")))


FRAME_FORMATS = {"poster_portrait": "uk-6-sheet", "billboard": "uk-48-sheet", "phone": "meta-stories-9x16", "screen": "film-16x9",
                 "spread": "mag-a4-dps", "strip": "uk-bus-tside"}
#: The frame a channel's generated picture is shown in (graphics.frame_of): film in a screen, social on a phone, OOH and print on a poster.
FRAME_OF_CHANNEL = {"ooh": "poster_portrait", "social": "phone", "film": "screen", "print": "poster_portrait", "display": "strip"}
#: deck-graphics slice 3: a film execution's storyboard strip takes 3 to 6 Production frames in shot order, all Production or none. Up to STRIP_ROW
#: frames make one row; more make two (round 3: a storyboard of six was cut to four and the slide said six). More than STRIP_MAX are sampled.
STRIP_MIN, STRIP_MAX, STRIP_ROW = 2, 6, 4   # UAT round 4: two placeable frames are a strip of two (was 3: the slide showed one of two)


def strip_rows(n: int) -> list:
    """The frames per row of a strip of ``n`` frames: one row up to STRIP_ROW, else two rows, the first holding the extra ((5) -> [3, 2], (6) -> [3, 3])."""
    return [n] if n <= STRIP_ROW else [(n + 1) // 2, n // 2]
#: deck-prod-picker (deck-graphics part 5): what a picked Production picture none of its sources yielded says, in production.json, report.json
#: and the slot's reason. Never skipped silently and never replaced by a generated picture without the person choosing.
PRODUCTION_NOT_REACHABLE = "not reachable — re-save or export in Production"
#: The fetch allow-list of Production's provider output hosts (Q12) lives in this policy file, EMPTY by default: the fetch refuses until
#: the hosts are named there. A host must also appear in the .clan's own locations.
PRODUCTION_FETCH_POLICY = "policy/production_fetch.yaml"
#: Slide types that may carry a picture. Every other type is an evidence slide and takes none.
PICTURE_SLIDE_TYPES = ("title", "appendix", "territory", "idea", "execution", "audience", "real_question", "close",
                       "solution", "product", "proposition", "insight")
#: deck-more-pictures: picture types that take a picture only when Production or the Brand Clan gives one (never asked for, never generated):
#: drawn by their own text layouts otherwise, and not counted as a creative slide missing its picture.
OPTIONAL_PICTURE_TYPES = ("proposition",)


def picture_of(slide: dict) -> tuple:
    """``(type, title)`` a slide's pictures belong to: its own, or, for an evidence slide that absorbed a picture slide in a merge
    (deck-look: channel_roles takes an execution, ``slide.merged``), the absorbed slide's. So the absorbed execution's picture, its slot
    aspect and its anchor (``execution:<channel>``) travel with its words onto the merged slide; nothing else changes."""
    t = slide.get("type")
    if t not in PICTURE_SLIDE_TYPES:
        for m in slide.get("merged") or []:
            if m.get("type") in PICTURE_SLIDE_TYPES:
                return m["type"], m.get("title") or ""
    return t, slide.get("title") or ""

#: Theme (contract section 6.1 and 6.2). COLOR_ROLES equals ``theme.COLOR_FIELDS``.
COLOR_ROLES = ("ink", "paper", "panel", "rule", "mute", "accent", "accent_ink", "on_dark", "on_dark_mute", "accent_on_dark")
THEME_SOURCES = ("default", "brand_clan", "style_pack", "agency_look", "brand_file", "master")
#: The tiers that can give a token (meta.theme.from), highest first; "derived" is a token no tier gave (look.py).
THEME_TIERS = ("master", "brand_clan", "brand_file", "style_pack", "agency_look", "default")
LOGO_PLACEMENTS = ("cover_only", "cover_and_footer", "none")
ACCENT_USES = ("fill", "outline")
HEADER_POSITIONS = ("left", "center")
THEME_NAMES = ("napkin", "brand", "classic")

#: Deck preferences (contract section 6.3): the user's choices, each with a default (the first value) and who made it.
PICTURES_ON = ("creative_cover", "creative", "none", "custom")
DENSITY_LEVELS = ("lean", "standard", "detailed")
#: Words on a content slide per density level; ``detailed`` is the slide type's own budget in SLIDE_TYPES. Napkin defaults,
#: to be tuned on the visual checklist. The fit ladder in layouts.py applies them (a point over the target moves to the notes).
DENSITY_WORDS = {"lean": 30, "standard": 60}


def lean_budget(type_: str, profile: dict | None = None) -> dict:
    """Return a slide type's lean title/body/block caps, with a profile recipe override."""
    base = dict(SLIDE_TYPES.get(type_, {}).get("lean") or {"title": 16, "body": DENSITY_WORDS["lean"], "block": DENSITY_WORDS["lean"]})
    override = (((profile or {}).get("recipe") or {}).get("density") or {}).get("lean") or {}
    if isinstance(override, dict) and isinstance(override.get(type_), dict):
        base.update({k: v for k, v in override[type_].items() if k in ("title", "body", "block")})
    return base
#: The default density by ``inputs.format``: a presented pitch is lean, a leave-behind keeps today's budgets.
DENSITY_DEFAULTS = {"pitch": "lean", "full": "detailed"}
PICTURE_SOURCES = ("existing", "generated")
PICTURE_CAP_USD_DEFAULT = 2.0   # deck-picture-controls (Sai, 1 Dec 2026): $2.00 a deck, the engine default and UAT
PICTURE_CAP_USD_MAX = 10
BRAND_WEARS = ("agency", "client", "co_branded")
STYLE_PACK_USES = ("territory", "other")
PICTURE_APPROVERS = ("owner", "named")
PREFERENCE_VIA = ("question", "start", "review")
TEXT_MODES = ("condense", "preserve")
PREFERENCE_SOURCES = ("person", "default")

#: Issues (contract section 7). ISSUE_CHECKS is every name an issue may carry: today's validator and render checks, then the
#: names reserved for the features that will raise them.
ISSUE_SOURCES = ("schema", "validate", "qa_render", "image_guard", "critic")
ISSUE_LEVELS = ("error", "warn")
ISSUE_SEVERITIES = ("blocker", "major", "minor")
ISSUE_STATUSES = ("open", "fixed", "unfixed", "rolled_back", "left_for_person")
ISSUE_FIXES = ("shrink", "switch_layout", "shorten", "split", "overflow_to_notes", "add_scrim", "crop_image", "regen_image",
               "drop_image", "needs_human")
QA_RENDER_CHECKS = ("off_slide", "margin", "text_overlap", "text_overflow", "min_font", "placeholder", "contrast", "mostly_empty",
                    "one_corner", "qa_internal", "unreadable", "picture_stretch", "picture_lowres", "text_on_image_contrast", "q_no_hole", "mock_text_overflow",
                    "text_collision", "word_break")   # finish fixes: text running out of its frame into another's; a display word broken
#: Raised by the layout plan (layouts.py) and the repair loop; once reserved, now live, so the checklist's l_slots_clean can answer.
LAYOUT_CHECKS = ("slot_limit", "slot_missing", "slot_unknown", "slot_stale", "block_unbound", "layout_unknown", "text_on_image_fallback")
RESERVED_CHECKS = ("golden_echo", "layout_repeat", "title_drift", "line_length", "image_style_mixed", "export_failed")
#: The vision critic's question ids (visual_rubric.json): issues with source ``critic`` carry these as their check name.
CRITIC_CHECKS = ("v_one_focus", "v_balance", "v_not_crowded", "v_looks_finished", "v_image_fits", "v_image_clean", "v_text_on_image",
                 "v_crop_ok", "v_one_style", "v_rhythm")
ISSUE_CHECKS = tuple(dict.fromkeys(CHECKS + QA_RENDER_CHECKS + LAYOUT_CHECKS + RESERVED_CHECKS + CRITIC_CHECKS))

#: Repair policy (contract section 8).
REPAIR_LADDER = ("shrink", "switch_layout", "shorten", "split", "overflow_to_notes", "needs_human")
REPAIR_SHORTEN_GUARDS = ("no_new_number", "refs_kept", "not_longer", "label_titles_untouched", "ledger_kept", "own_words")
#: Why a repair run stopped (repair.json ``stopped``; the template's repair.stopped enum).
REPAIR_STOPS = ("max_rounds", "nothing_to_do", "clean", "no_progress", "rolled_back", "qa_unreadable", "time_cap")
#: A scrim on a picture slot (fixes.images.<sid>.<slot>.scrim; deck.schema.json image_slot.scrim).
IMAGE_SCRIMS = ("none", "dark", "light")
REPAIR_IMAGE_ON_FLAG = ("wait_for_person", "regen_then_drop")
REPAIR_CRITIC_FIXES = ("switch_layout", "regen_image", "crop_image", "add_scrim")
REPAIR_MAX_ROUNDS = 2
REPAIR_KEEP_ROUND_IF = "blockers_and_majors_not_up_and_no_new_validator_error"

#: Visual critic rubric (contract section 8).
RUBRIC_FIXES = ("switch_layout", "regen_image", "crop_image", "add_scrim", "none")
RUBRIC_PASS_IS = ("yes", "no")
RUBRIC_SEVERITIES = ("major", "minor")


def _name_words(s) -> list:
    return re.findall(r"[\w']+", str(s or "").lower())


def client_and(client, rest) -> str:
    """deck-simple-plan (owner 2026-12-08): 'Client: rest' said once. When ``rest`` (a project name, a line) already starts with the client's
    name, it is the whole title ('Marl and Maker Barista Launch', never 'Marl and Maker: Marl and Maker Barista Launch'); the same name
    twice is said once; either one missing leaves the other. deck-looks: a ``rest`` that names the client anywhere, as whole words, is the
    whole title too ('Zero Launch for Fizzwell', never 'Fizzwell: Zero Launch for Fizzwell')."""
    c, r = str(client or "").strip(), str(rest or "").strip()
    c, r = ("" if re.fullmatch(r"\[[^\]]*\]", x) else x for x in (c, r))   # RT2: a '[Project]' placeholder is no name (the PDF title read 'Client: [Project]')
    if not c or not r:
        return c or r
    cw, rw = _name_words(c), _name_words(r)
    if cw and any(rw[i:i + len(cw)] == cw for i in range(len(rw) - len(cw) + 1)):
        return r
    return f"{c}: {r}"
