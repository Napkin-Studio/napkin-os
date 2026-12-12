"""build_deck@1 — Deck Maker: one segment of a run, through the deck engine (middleware-api.md §12).

The document's prompt (inputs.prompt), kind, format and picked deck type (inputs.deck_type) go to the engine with the person's approvals (run.approvals, which the app
writes); the engine runs to the next gate, or on to the finished deck once the last gate is approved. With NAPKIN_DECK_ENGINE_URL
unset there is no engine: the task says so, and writes nothing."""

import re

from .. import marks
from ..deck import engine as eng
from ..deck.job import DeckJob
from ..doc import ctx_data
from ..util import TaskError, bad

NAME, TASK, VERSION, KIND, CAPABILITY_MAJOR = "build_deck", "build_deck", "1.0", "deck", 1


def _flat(v) -> str:
    if isinstance(v, str):
        return v
    if isinstance(v, dict):
        return " ".join(_flat(x) for x in v.values())
    if isinstance(v, (list, tuple)):
        return " ".join(_flat(x) for x in v)
    return "" if v is None else str(v)


def _at(data, path):
    cur = data
    for part in re.findall(r"[^.\[\]]+", str(path)):
        if isinstance(cur, dict):
            cur = cur.get(part)
        elif isinstance(cur, list) and part.isdigit() and int(part) < len(cur):
            cur = cur[int(part)]
        else:
            return None
    return cur


def marks_of(data: dict, chain: list) -> list:
    """The parts a person marked Confidential, as provenance for presentation; it never blocks a model or picture call (the split mark,
    2026-11-29: Confidential keeps a part out of Napkin's own RAG, layers, training and evals only). The Deck's own and each upstream brief's
    ``confidential_fields``, a ``classify`` decision with any exclusion (marks.any_exclusion: the four flags, ``corpus: false``, a legacy
    ``model: false``) on a path of one of those, and materials whose licence is ``client-confidential``. Always a list:
    an empty one says the document was checked and nothing is marked (the engine refuses pictures when the key is absent)."""
    out, seen = [], set()
    scopes = [("", data)] + [(f"upstream.{k}.", v) for k, v in (data.get("upstream") or {}).items() if isinstance(v, dict)]
    for k, v in (data.get("upstream") or {}).items():   # what a carried Production project or brief carried itself (its full brief; its research,
        # 5-tool run 2026-11-26): the host sends those under the entry's own upstream, and marked parts are marked there too. Never a kit's.
        if not isinstance(v, dict) or isinstance(v.get("kit"), dict):
            continue
        for k2, v2 in (v.get("upstream") if isinstance(v.get("upstream"), dict) else {}).items():
            if isinstance(v2, dict):
                scopes.append((f"upstream.{k}.upstream.{k2}.", v2))

    def add(path, text, kind):
        text = _flat(text).strip()
        if text and (path, kind) not in seen:
            seen.add((path, kind))
            out.append({"path": path, "text": text, "kind": kind})
    for prefix, d in scopes:
        for path in d.get("confidential_fields") or []:
            add(prefix + str(path), _at(d, path), "confidential_field")
        mats = d.get("materials")
        for mid, m in (mats.items() if isinstance(mats, dict) else [(x.get("id"), x) for x in mats or [] if isinstance(x, dict)]):
            if isinstance(m, dict) and str(m.get("licence") or "").lower() == "client-confidential":
                add(f"{prefix}materials[{mid}]", f"{m.get('name') or ''} {m.get('text') or ''}", "licence")
    for k, v in (data.get("upstream") or {}).items():   # a carried Production project: the brief parts it froze as Confidential (its spine, in full)
        if isinstance(v, dict) and v.get("app") == "production-tool":
            for bid, b in (v.get("briefs") or {}).items():
                for part in (b or {}).get("confidential") or []:
                    add(f"upstream.{k}.briefs.{bid}.spine.{part}", ((b.get("spine") or {}).get(part)), "confidential_field")
    for d in chain or []:
        if not isinstance(d, dict) or d.get("kind") != "classify" or d.get("superseded_by"):
            continue
        if not marks.any_exclusion(d.get("licence")):
            continue
        for tg in d.get("targets") or []:
            if isinstance(tg, str) and "#" in tg:
                path = tg.split("#", 1)[1]
                for prefix, sc in scopes:
                    v = _at(sc, path)
                    if v is not None:
                        add(prefix + path, v, "classify")
    return out


#: deck-types: the model stages a Change-sheet confirmation may name (inputs.deck_type.confirmed_stages).
MODEL_STAGES = ("a", "b", "c", "d", "i")


def deck_type_of(inputs: dict) -> dict | None:
    """The person's explicit pick on the type picker, as the engine takes it: ``{id, confirmed_stages?}`` from ``inputs.deck_type``; None when
    there is no pick ('Not sure', null or absent). The engine checks the id (an unknown or switched-off type is its 400)."""
    v = inputs.get("deck_type")
    if not isinstance(v, dict) or not isinstance(v.get("id"), str) or not v["id"].strip():
        return None
    out = {"id": v["id"].strip()}
    conf = [s for s in (v.get("confirmed_stages") or []) if s in MODEL_STAGES]
    if conf:
        out["confirmed_stages"] = conf
    return out


#: deck-slide-size: the slide sizes the engine draws (engine spec.SLIDE_SIZES).
SIZES = ("16:9", "4:3", "a4")


#: A part of a built slide, as the page names it (render_web's data-part): a title, a block or an item of one.
_PART_ID = re.compile(r"s[0-9]{2,3}\.(?:title|b[0-9]{1,3}(?:\.i[0-9]{1,3})?)")


def vouched_of(data: dict) -> dict:
    """Editable Deck slides (package 65): the lines the person vouched for, ``{<part id>: {by, at}}``, read from the document's
    ``intake.verified`` (I vouch for it writes ``intake.verified.<part id>``, the way a confirm item is verified). Only keys that name a
    part of a slide; {} when there is none. The engine reads them as ``review.vouched``: a figure on such a line is the person's word."""
    intake = data.get("intake") if isinstance(data.get("intake"), dict) else {}
    ver = intake.get("verified") if isinstance(intake.get("verified"), dict) else {}
    return {k: {"by": str(v.get("by") or ""), "at": str(v.get("at") or "")} for k, v in ver.items()
            if isinstance(k, str) and _PART_ID.fullmatch(k) and isinstance(v, dict)}


def size_of(data: dict) -> str | None:
    """The person's slide size: ``look.size.canvas`` (Start, Review), else their answer to the intake's ``q_pref_size`` card
    (``intake.answers.q_pref_size.option_id``, not a skip); None when neither names one of the three (the engine then uses the recipe's or 16:9)."""
    look = data.get("look") if isinstance(data.get("look"), dict) else {}
    sz = look.get("size") if isinstance(look.get("size"), dict) else {}
    if sz.get("canvas") in SIZES:
        return sz["canvas"]
    intake = data.get("intake") if isinstance(data.get("intake"), dict) else {}
    ans = (intake.get("answers") or {}).get("q_pref_size") if isinstance(intake.get("answers"), dict) else None
    if isinstance(ans, dict) and not ans.get("skipped") and ans.get("option_id") in SIZES:
        return ans["option_id"]
    return None


def layouts_of(data: dict) -> tuple[dict, dict]:
    """G3 57: the person's layout picks, ``look.layouts`` (slide id to layout id; a null is the deck's own pick again, left out) and
    ``look.layout_keys`` (slide id to the slide's identity across builds), as the engine reads them. ({}, {}) when there is none."""
    look = data.get("look") if isinstance(data.get("look"), dict) else {}
    lays = {k: v for k, v in (look.get("layouts") or {}).items() if isinstance(k, str) and re.fullmatch(r"s\d{2,3}", k)
            and isinstance(v, str) and re.fullmatch(r"[a-z][a-z0-9_]{2,31}", v)} if isinstance(look.get("layouts"), dict) else {}
    keys = look.get("layout_keys") if isinstance(look.get("layout_keys"), dict) else {}
    return lays, {k: v for k, v in keys.items() if k in lays and isinstance(v, str) and re.fullmatch(r"[A-Za-z0-9_.:-]{1,80}", v)}


def make_pictures_of(data: dict) -> bool | None:
    """deck-picture-controls: the person's 'Make pictures when the deck is short' switch, ``look.make_pictures.on`` (Start); None when they
    never set it (the engine's default, on, applies). Sent as ``look.make_pictures``, a boolean."""
    look = data.get("look") if isinstance(data.get("look"), dict) else {}
    mp = look.get("make_pictures")
    v = mp.get("on") if isinstance(mp, dict) else mp
    return v if isinstance(v, bool) else None


def picture_cap_raise_of(run: dict) -> dict | None:
    """deck-picture-rule (decision 14): the person's one raise of this deck's picture limit, ``run.picture_cap_raise {by, at, usd}``, written
    when they press 'Raise the limit' on Review. Sent on every build as ``picture_cap_raise``: the engine records the first one beside the
    deck's spend ledger and says in the report why any other (a second raise, one past $3.00) was refused. Only those three keys go."""
    v = run.get("picture_cap_raise")
    return {k: v[k] for k in ("by", "at", "usd") if k in v} if isinstance(v, dict) else None


#: A reserve id as the engine writes it (engine assemble._RESERVE_ID): rv-<slide type>-<8 hex>, a repeat numbered.
_RESERVE_ID = re.compile(r"^rv-[a-z_]+-[0-9a-f]{8}(?:-\d+)?$")
#: The most asks sent: a deck never presents more than 15 slides (engine spec.PRESENT_CEILING).
ADD_SLIDES_MAX = 15


def add_slides_of(run: dict) -> list:
    """Package 40 (owner decisions 7 and 15): the person's 'Make this slide' asks, ``run.add_slides [{id, by, at}]``, written when they press
    it on a held-back slide in Review. Sent on every build as ``add_slides`` (those three keys only), so a slide asked for stays in the deck;
    the engine builds each from the reserve and refuses, with why, one past the 15-slide limit. An ask that is not a reserve id, a person
    (human:<id>) and a time is left out, so one bad entry never stops the deck from building; the first ask for an id is kept."""
    out, seen = [], set()
    for q in run.get("add_slides") if isinstance(run.get("add_slides"), list) else []:
        if not (isinstance(q, dict) and isinstance(q.get("id"), str) and _RESERVE_ID.match(q["id"]) and q["id"] not in seen
                and isinstance(q.get("by"), str) and re.fullmatch(r"human:\S{1,120}", q["by"])
                and isinstance(q.get("at"), str) and q["at"].strip() and len(q["at"]) <= 64):
            continue
        seen.add(q["id"])
        out.append({"id": q["id"], "by": q["by"], "at": q["at"]})
    return out[:ADD_SLIDES_MAX]


_PERSON = re.compile(r"human:\S{1,120}")
_TYPE = re.compile(r"[a-z_]{1,40}")
#: The most slide types one deck has written on request (engine deck.lineup.WRITES_MAX).
WRITE_SLIDES_MAX = 6


def _asked(q) -> bool:
    return isinstance(q, dict) and isinstance(q.get("by"), str) and bool(_PERSON.fullmatch(q["by"])) \
        and isinstance(q.get("at"), str) and bool(q["at"].strip()) and len(q["at"]) <= 64


def lineup_of(run: dict) -> dict | None:
    """deck-lineup-ui: the person's line-up from the storyline sign-off, ``run.lineup_choice {type, lineup: [slide types], by, at}``, sent
    on every build as ``lineup`` (the engine presents exactly that, and leaves out, with why, one made for another deck type). A choice
    that is not a list of slide types by a person at a time is left out, so it never stops the deck from building."""
    lc = run.get("lineup_choice")
    if not (_asked(lc) and isinstance(lc.get("lineup"), list) and 0 < len(lc["lineup"]) <= ADD_SLIDES_MAX
            and all(isinstance(t, str) and _TYPE.fullmatch(t) for t in lc["lineup"])):
        return None
    return {**({"type": lc["type"]} if isinstance(lc.get("type"), str) and _TYPE.fullmatch(lc["type"]) else {}),
            "lineup": list(lc["lineup"]), "by": lc["by"], "at": lc["at"]}


def move_out_of(run: dict) -> list:
    """deck-lineup-ui: the person's Move out asks on presented slides, ``run.move_out [{id, by, at}]`` (the reverse of Make this slide),
    sent on every build as ``move_out`` (those three keys only); a bad entry is left out, the first ask for an id kept."""
    out, seen = [], set()
    for q in run.get("move_out") if isinstance(run.get("move_out"), list) else []:
        if not (_asked(q) and isinstance(q.get("id"), str) and _RESERVE_ID.match(q["id"]) and q["id"] not in seen):
            continue
        seen.add(q["id"])
        out.append({"id": q["id"], "by": q["by"], "at": q["at"]})
    return out[:ADD_SLIDES_MAX]


def write_slides_of(run: dict) -> list:
    """deck-lineup-ui: Add a slide, ``run.write_slides [{type, by, at}]``: the slide types the person asked to have written, sent on every
    build as ``write_slides``; the engine writes each once (live only) and presents it. A bad entry is left out, the first ask for a type kept."""
    out, seen = [], set()
    for q in run.get("write_slides") if isinstance(run.get("write_slides"), list) else []:
        if not (_asked(q) and isinstance(q.get("type"), str) and _TYPE.fullmatch(q["type"]) and q["type"] not in seen):
            continue
        seen.add(q["type"])
        out.append({"type": q["type"], "by": q["by"], "at": q["at"]})
    return out[:WRITE_SLIDES_MAX]


def with_production(data: dict, pu) -> dict:
    """``data`` with the carried Production project put back whole under ``upstream.<id>``. The host sends ``clan.data.upstream`` as an index
    (middleware-api.md §1) and the project beside it as ``clan.production_upstream {id, data}``; the marks and the engine read the project from
    ``data.upstream`` as it is in the document. A ``pu`` that is not ``{id, data: {app: production-tool}}`` changes nothing."""
    if not (isinstance(pu, dict) and isinstance(pu.get("id"), str) and pu["id"] and isinstance(pu.get("data"), dict)
            and pu["data"].get("app") == "production-tool"):
        return data
    up = data.get("upstream") if isinstance(data.get("upstream"), dict) else {}
    return {**data, "upstream": {**up, pu["id"]: pu["data"]}}


def is_territories(v) -> bool:
    """A Territories document's data: routes, the greenlit list and the crew (the contract's required members; the host and the engine test the same)."""
    return isinstance(v, dict) and all(isinstance(v.get(k), list) for k in ("territories", "greenlit", "crew"))


def with_territories(data: dict, tu) -> dict:
    """``data`` with the carried Territories document put back whole under ``upstream.<id>``. The host sends ``clan.data.upstream`` as an index
    (middleware-api.md §1) and the document beside it as ``clan.territories_upstream {id, data}``; the marks and the engine read it from
    ``data.upstream`` as it is in the document. A ``tu`` that is not ``{id, data}`` of a Territories document changes nothing."""
    if not (isinstance(tu, dict) and isinstance(tu.get("id"), str) and tu["id"] and is_territories(tu.get("data"))):
        return data
    up = data.get("upstream") if isinstance(data.get("upstream"), dict) else {}
    return {**data, "upstream": {**up, tu["id"]: tu["data"]}}


def territories_upstream_of(data: dict) -> dict | None:
    """``{id, data}``: the Territories document the Deck carries under ``data.upstream`` (the first one), as the engine reads it: its sent routes are
    gate 2's territories. The pictures are not in it: a picture is a link (its sha256) there."""
    for k, v in (data.get("upstream") or {}).items():
        if is_territories(v):
            return {"id": str(k), "data": v}
    return None


def with_brief(data: dict, bu) -> dict:
    """``data`` with the carried brief put back whole under ``upstream.<id>``. The host sends ``clan.data.upstream`` as an index (middleware-api.md
    §1) and a Deck's brief beside it as ``clan.brief_upstream {id, data}``, as it sends a Production project (UAT round 4 L2: without it
    ``brief_upstream_of`` found only index entries and the engine built from an empty brief). A ``bu`` that is not ``{id, data}`` of a brief
    (never a Production project) changes nothing."""
    if not (isinstance(bu, dict) and isinstance(bu.get("id"), str) and bu["id"] and isinstance(bu.get("data"), dict)
            and bu["data"].get("app") != "production-tool" and any(k in bu["data"] for k in BRIEF_KEYS)):
        return data
    up = data.get("upstream") if isinstance(data.get("upstream"), dict) else {}
    return {**data, "upstream": {**up, bu["id"]: bu["data"]}}


def production_upstream_of(data: dict) -> dict | None:
    """``{id, data}``: the Production project (``app: production-tool``) the Deck carries under ``data.upstream`` (the first one), as the engine
    reads it (finals, assets, sizes, briefs). The pictures are not in it: they are held by the relay under their sha256."""
    for k, v in (data.get("upstream") or {}).items():
        if isinstance(v, dict) and v.get("app") == "production-tool":
            return {"id": str(k), "data": v}
    return None


#: The fields a Brief Maker document's data holds (the deck engine's inputs.CLAN_FIELDS values): an upstream entry with any of them is a brief.
BRIEF_KEYS = ("objectives", "audience", "single_minded_proposition", "reasons_to_believe", "desired_response", "tone_and_world", "mandatories",
              "background", "insight", "competitor_context", "budget_and_scope", "capture")


def brief_upstream_of(data: dict) -> dict | None:
    """``{id, data}``: the brief (a Brief Maker's data) the Deck carries under ``data.upstream`` (the first one; never a Production project or a
    Style Pack / Brand Clan kit), for the engine's intake and evidence. UAT round 4 L2: it was never sent, so a brief-only deck built from an
    empty brief and the intake abstained on every field."""
    for k, v in (data.get("upstream") or {}).items():
        if not isinstance(v, dict) or v.get("app") == "production-tool" or isinstance(v.get("kit"), dict):
            continue
        if any(f in v for f in BRIEF_KEYS):
            return {"id": str(k), "data": v}
    return None


def assets_of(v, loopback: bool = False) -> dict | None:
    """``{base, pass}`` from napkin-web's ``payload.production_assets`` (an https relay base and the signed assets pass), else None: a pass
    that is not exactly that shape is dropped, never forwarded. It is a bearer token for one agency's pictures: it goes in the engine
    request body and nowhere else (not the document, the job's view, a log line or an error message)."""
    if not isinstance(v, dict):
        return None
    base, tok = v.get("base"), v.get("pass")
    local = loopback and isinstance(base, str) and base.startswith("http://")   # dev opt-in (settings.deck_relay_loopback); the engine still checks the host
    if not (isinstance(base, str) and (base.startswith("https://") or local) and isinstance(tok, str) and tok.startswith("v1.") and len(tok) <= 4096):
        return None
    return {"base": base.rstrip("/"), "pass": tok}


def members_of(clan) -> dict | None:
    """``{facts, findings, sources, decisions}``: the research the Deck document carries (its merged members and decision chain, as the host
    sends them beside the data), for the engine's evidence. None when there are none: a deck of a prompt alone sends nothing."""
    clan = clan if isinstance(clan, dict) else {}
    chain = clan.get("decision_chain")
    out = {"facts": clan.get("facts"), "findings": clan.get("findings"), "sources": clan.get("sources"),
           "decisions": chain.get("decisions") if isinstance(chain, dict) else chain}
    out = {k: v for k, v in out.items() if isinstance(v, (list, dict)) and v}
    return out if out.get("facts") or out.get("findings") else None


def research_upstream_of(clan) -> dict | None:
    """deck-carry G3: ``{id, data: {report?, asks?}}``, the Research document the Deck carries as the host sends it beside the index
    (``clan.research_upstream``, cut to its report and the person's questions), for the engine: answered questions in the report become
    evidence lines, its confirm and not-researched lists open questions. None when there is none; anything else is dropped."""
    ru = (clan or {}).get("research_upstream") if isinstance(clan, dict) else None
    if not (isinstance(ru, dict) and isinstance(ru.get("id"), str) and ru["id"] and isinstance(ru.get("data"), dict)):
        return None
    data = {k: ru["data"][k] for k in ("report", "asks") if isinstance(ru["data"].get(k), dict)}
    return {"id": ru["id"], "data": data} if data else None


#: The most logo bytes (base64) a Brand Clan carries to the engine (the host caps the files at 4 MB; base64 adds a third).
BRAND_LOGOS_MAX = 6 * 1024 * 1024
BRAND_EXAMPLES_MAX = 24 * 1024 * 1024


def brand_upstream_of(clan) -> dict | None:
    """``{id, version, data, logos, examples}``: the Brand Clan the Deck wears, as the host sends it beside the upstream index (``clan.brand_upstream``:
    its frozen copy and its logo/example files, ``human/assets/brand/<id>/<file>`` to base64). Anything else is dropped, never forwarded. Acceptance
    A60: only the index reached the engine, so a deck whose Start said it wore the client's Brand Clan was built in the default look."""
    bc = (clan or {}).get("brand_upstream") if isinstance(clan, dict) else None
    if not isinstance(bc, dict) or not isinstance(bc.get("id"), str) or not bc["id"] or not isinstance(bc.get("data"), dict):
        return None
    logos = bc.get("logos") if isinstance(bc.get("logos"), dict) else {}
    prefix = f"human/assets/brand/{bc['id']}/"
    kept, size = {}, 0
    for k, v in logos.items():
        if isinstance(k, str) and k.startswith(prefix) and ".." not in k and isinstance(v, str):
            size += len(v)
            if size > BRAND_LOGOS_MAX:
                break
            kept[k] = v
    examples = bc.get("examples") if isinstance(bc.get("examples"), dict) else {}
    kept_examples, example_size = {}, 0
    for k, v in examples.items():
        if isinstance(k, str) and k.startswith(prefix) and ".." not in k and isinstance(v, str):
            example_size += len(v)
            if example_size > BRAND_EXAMPLES_MAX:
                break
            kept_examples[k] = v
    out = {"id": bc["id"], "data": bc["data"], "logos": kept, "examples": kept_examples}
    if isinstance(bc.get("version"), int):
        out["version"] = bc["version"]
    return out


#: The most characters of one attached document's text the build carries (the page keeps no more: schema.json inputs.documents[].text).
DOC_TEXT_MAX = 120_000
#: The most base64 characters of one attached file the build carries (the host sends at most 10 MB a file), and how many files (the engine's cap).
DOC_DATA_MAX = (10 * 1024 * 1024 + 2) // 3 * 4
DOC_MAX = 20


def _attached(clan) -> dict:
    """``{name: entry}`` of what the host sent of the attached files (``clan.attached_documents``, package 61): ``{name, data}`` the bytes in
    base64, ``{name, text, why}`` an oversized file's extracted words, ``{name, skipped}`` a file not sent and why. A malformed entry is dropped."""
    raw = (clan or {}).get("attached_documents") if isinstance(clan, dict) else None
    out = {}
    for x in raw if isinstance(raw, list) else []:
        name = x.get("name") if isinstance(x, dict) else None
        if not (isinstance(name, str) and name.strip()) or name in out:
            continue
        if isinstance(x.get("data"), str) and x["data"] and len(x["data"]) <= DOC_DATA_MAX:
            out[name] = {"name": name, "data": x["data"]}
        elif isinstance(x.get("text"), str) and x["text"].strip() and len(x["text"]) <= DOC_TEXT_MAX:
            out[name] = {"name": name, "text": x["text"], **({"why": x["why"][:300]} if isinstance(x.get("why"), str) and x["why"].strip() else {})}
        elif isinstance(x.get("skipped"), str) and x["skipped"].strip():
            out[name] = {"name": name, "skipped": x["skipped"][:300]}
    return out


def documents_of(inputs: dict, clan=None) -> list:
    """The attached documents as the engine reads them (``--doc``), in the order the person attached them: ``{name, text}`` for a file whose
    words the page kept (inputs.documents[].text, package 58), else what the host sent of the file (``clan.attached_documents``, package 61):
    ``{name, data}`` its bytes, ``{name, text, why}`` an oversized file's words, ``{name, skipped}`` a file not sent, which the engine lists as
    not read with that reason, never silently dropped. A file the host sent nothing for (an older host) is left out, as before; so is a
    malformed entry or one past the cap. Package 58: a .txt brief never reached the engine; package 61: neither did a PDF, Word or PowerPoint."""
    out, seen = [], set()
    sent = _attached(clan)
    docs = inputs.get("documents")
    for x in docs if isinstance(docs, list) else []:
        name = x if isinstance(x, str) else (x.get("name") if isinstance(x, dict) else None)
        if not (isinstance(name, str) and name.strip()) or name in seen or len(out) >= DOC_MAX:
            continue
        text = x.get("text") if isinstance(x, dict) else None
        if isinstance(text, str) and text.strip() and len(text) <= DOC_TEXT_MAX:
            out.append({"name": name, "text": text})
        elif name.strip() in sent:   # the host trims the name it reads the file by
            out.append({**sent[name.strip()], "name": name})
        else:
            continue
        seen.add(name)
    return out


#: What the engine reads of a gate request (deck-gate-edits); the app's status stays in the document.
REQUEST_KEYS = ("id", "gate", "kind", "by", "at", "note", "own", "beats", "proposition")   # beats, proposition: gate 1's rewrite around the person's edits


def requests_of(run: dict) -> list:
    """The waiting gate requests that carry an id (retry, own idea, gate 1's rewrite around the person's edits), as the engine takes them; a request without an id is a record only."""
    out = []
    for q in run.get("gate_requests") or []:
        if isinstance(q, dict) and q.get("status") == "waiting" and isinstance(q.get("id"), str) and q["id"] and q.get("kind") in ("retry", "own", "edit"):
            out.append({k: q[k] for k in REQUEST_KEYS if k in q})
    return out


#: deck-simple-page: the parts the person asked to be written fresh rather than reused from a source (inputs.fresh_parts), in this order.
FRESH_PARTS = ("story", "idea", "exec", "plan", "case")
#: The same parts as the engine names them (engine/deck/sourced.py FRESH_PARTS, which refuses any other name with a 400): the page and the
#: document say story and exec, the engine storyline and executions. Translated once, here, as the request is built.
ENGINE_PART = {"story": "storyline", "idea": "idea", "exec": "executions", "plan": "plan", "case": "case"}
#: The research the deck carries as its own members (facts, findings), named in inputs.exclude_upstream when the person unticks Research.
RESEARCH_TOKEN = "research"
EXCLUDE_MAX = 64


def exclusions_of(inputs: dict) -> list:
    """``inputs.exclude_upstream``: the sources the person unticked on Start, as they wrote them, each once: an upstream document's id,
    ``research`` (the research members), or ``<Territories id>#<route id>`` (one greenlit route). Anything that is not a short string is dropped."""
    out = []
    for x in inputs.get("exclude_upstream") if isinstance(inputs.get("exclude_upstream"), list) else []:
        if isinstance(x, str) and x.strip() and len(x) <= 240 and x.strip() not in out:
            out.append(x.strip())
    return out[:EXCLUDE_MAX]


def fresh_parts_of(inputs: dict) -> list:
    """``inputs.fresh_parts``: the parts to write fresh, those of FRESH_PARTS only, in that order."""
    v = inputs.get("fresh_parts")
    want = set(x for x in v if isinstance(x, str)) if isinstance(v, list) else set()
    return [p for p in FRESH_PARTS if p in want]


def _without_routes(doc: dict, routes: set) -> dict | None:
    """A Territories document without the routes the person unticked: out of ``greenlit`` and every send's ``territory_ids``; None when no
    route the deck would read is left (the document is then left out whole)."""
    greenlit = [g for g in doc.get("greenlit") or [] if not (isinstance(g, dict) and g.get("territory_id") in routes)]
    sends = []
    for x in doc.get("sends") or []:
        if isinstance(x, dict) and isinstance(x.get("territory_ids"), list):
            x = {**x, "territory_ids": [t for t in x["territory_ids"] if t not in routes]}
        sends.append(x)
    live = [g.get("territory_id") for g in greenlit if isinstance(g, dict)] + [t for x in sends if isinstance(x, dict) and x.get("to") == "deck-maker" for t in x.get("territory_ids") or []]
    return {**doc, "greenlit": greenlit, "sends": sends} if live else None


def without_excluded(clan: dict, ex: list) -> dict:
    """The document as the engine is sent it, without the sources the person unticked (deck-simple-page): an excluded id leaves
    ``data.upstream`` and the side copies the host sends (``brief_upstream``, ``territories_upstream``, ``production_upstream``,
    ``brand_upstream``); ``research`` leaves the research members (facts, findings, sources); ``<id>#<route>`` leaves that route of a
    Territories document, and the document when none is left. Nothing else changes; the document itself is never written."""
    if not ex or not isinstance(clan, dict):
        return clan
    docs = {x for x in ex if "#" not in x and x != RESEARCH_TOKEN}
    routes: dict = {}
    for x in ex:
        if "#" in x:
            d, r = x.split("#", 1)
            routes.setdefault(d, set()).add(r)
    out = dict(clan)
    data = dict(ctx_data(clan) or {})
    up = data.get("upstream") if isinstance(data.get("upstream"), dict) else None
    if up is not None:
        kept = {}
        for k, v in up.items():
            if k in docs:
                continue
            if k in routes and is_territories(v):
                v = _without_routes(v, routes[k])
                if v is None:
                    continue
            kept[k] = v
        data["upstream"] = kept
    out["data"] = data
    for key in ("brief_upstream", "territories_upstream", "production_upstream", "brand_upstream", "research_upstream"):
        side = out.get(key)
        sid = side.get("id") if isinstance(side, dict) else None
        if sid in docs:
            out.pop(key, None)
        elif key == "territories_upstream" and sid in routes and is_territories(side.get("data")):
            v = _without_routes(side["data"], routes[sid])
            if v is None:
                out.pop(key, None)
            else:
                out[key] = {**side, "data": v}
    if RESEARCH_TOKEN in ex:
        for key in ("facts", "findings", "sources", "research_upstream"):   # deck-carry G3: the research's report and questions too
            out.pop(key, None)
        # PR 434 review: research also rides inside an attached brief, as the evidence of each how-to-win point (engine inputs.py
        # brief_from_data reads capture.how_to_win[].evidence). It leaves with the rest. The brief's own carried copy of its research
        # (its data.upstream) stays: the engine reads it only to check the Confidential marks on it, never as content, and a mark
        # naming a document the deck does not hold refuses the build.
        ups = out["data"].get("upstream")
        if isinstance(ups, dict):
            out["data"]["upstream"] = {k: (_without_evidence(v) if isinstance(v, dict) and any(f in v for f in BRIEF_KEYS) else v)
                                       for k, v in ups.items()}
        bu = out.get("brief_upstream")
        if isinstance(bu, dict) and isinstance(bu.get("data"), dict):
            out["brief_upstream"] = {**bu, "data": _without_evidence(bu["data"])}
    return out


def _without_evidence(brief: dict) -> dict:
    """A brief's data without the research quoted as its how-to-win points' evidence (``capture.how_to_win[].evidence``); the points stay."""
    cap = brief.get("capture")
    htw = cap.get("how_to_win") if isinstance(cap, dict) else None
    if not isinstance(htw, list):
        return brief
    return {**brief, "capture": {**cap, "how_to_win": [{k: v for k, v in h.items() if k != "evidence"} if isinstance(h, dict) else h
                                                        for h in htw]}}


def intake_answers_of(data: dict) -> dict:
    """``intake.answers`` as the page writes them ({qid: {text | option_id, at, skipped?}}), the null-cleared keys of a merge patch dropped."""
    it = data.get("intake") if isinstance(data.get("intake"), dict) else {}
    ans = it.get("answers") if isinstance(it.get("answers"), dict) else {}
    out = {}
    for qid, a in ans.items():
        if isinstance(qid, str) and isinstance(a, dict):
            row = {k: a[k] for k in ("text", "option_id", "at") if isinstance(a.get(k), str)}
            if a.get("skipped") is True:
                row["skipped"] = True
            if row:
                out[qid] = row
    return out


def start(req, caps, settings, jid):
    """Validate now (a 400 before any job, a 503 with no engine); build the job (the caller starts it)."""
    inputs0 = (ctx_data(req.clan) or {}).get("inputs")
    inputs0 = inputs0 if isinstance(inputs0, dict) else {}
    excluded, fresh = exclusions_of(inputs0), fresh_parts_of(inputs0)
    sent = without_excluded(req.clan, excluded)   # deck-simple-page: the unticked sources never reach the engine
    data = marks.without_internal_upstream(with_brief(with_territories(with_production(ctx_data(sent), (sent or {}).get("production_upstream")), (sent or {}).get("territories_upstream")), (sent or {}).get("brief_upstream")))   # Internal only parts never reach the engine
    inputs = data.get("inputs") if isinstance(data.get("inputs"), dict) else {}
    prompt = inputs.get("prompt") if isinstance(inputs.get("prompt"), dict) else {}
    docs = documents_of(inputs, sent)
    if not str(prompt.get("text") or "").strip() and not docs:   # package 60: a readable document alone builds a polished deck of it
        raise bad("give the deck something to build from: write what the deck is for, or attach a document it can read")
    port = eng.port_for(settings)
    if port is None:
        raise TaskError(503, "engine_unavailable", "no deck engine is configured for this middleware (NAPKIN_DECK_ENGINE_URL)")
    run = data.get("run") if isinstance(data.get("run"), dict) else {}
    approvals = run.get("approvals") if isinstance(run.get("approvals"), dict) else {}
    body = {"doc": req.doc,
            "inputs": {"prompt": {k: prompt.get(k) or "" for k in ("text", "client", "project", "agency")},
                       "kind": inputs.get("kind") or "agency", "format": inputs.get("format") or "pitch"},
            "approvals": approvals, "render": bool(getattr(settings, "deck_render", True)),
            "marks": marks_of(data, ((sent or {}).get("decision_chain") or {}).get("decisions") or [])}
    prod = inputs.get("production") if isinstance(inputs.get("production"), dict) else {}
    if re.fullmatch(r"(sha256:)?[0-9a-f]{64}", str(prod.get("sha256") or "")):   # the person's Production file (attach_production), on every build
        body["inputs"]["production"] = {"sha256": str(prod["sha256"]).removeprefix("sha256:"), "fetch": prod.get("fetch") is True,
                                        "look": prod.get("look") is True}
    if docs:   # packages 58, 61: the attached files (kept words, or the bytes the host sent), as sources the engine reads (--doc)
        body["documents"] = docs
    members = members_of(sent)
    if members:   # the research this deck carries: the engine's evidence (and its panel) knows it, not only the prompt
        body["members"] = members
    ru = research_upstream_of(sent)
    if ru:   # deck-carry G3: the research's report and the person's questions (never when Research is unticked: without_excluded took it out)
        body["research_upstream"] = ru
    bu = brief_upstream_of(data)
    if bu:   # spun off a brief: the engine builds from its fields (and a Production project's brief yields to it)
        body["brief_upstream"] = bu
    bc = brand_upstream_of(sent)
    if bc:   # the Brand Clan the deck wears, with its logo files (acceptance A60): the engine dresses the deck from it
        body["brand_upstream"] = bc
    pu = production_upstream_of(data)
    if pu:   # spun off from a Production project: carried whole, frozen; finals fill the slots first, pictures are fetched by link at build
        body["production_upstream"] = pu
        pa = assets_of(getattr(req, "production_assets", None), bool(getattr(settings, "deck_relay_loopback", False)))
        if pa:   # napkin-web's read-only pass for this person's pictures: to the engine's picture step only, never into the document
            body["production_assets"] = pa
    tu = territories_upstream_of(data)
    if tu:   # spun off from Territories: the routes the person sent are gate 2's territories and the idea's start (no model call for them)
        body["territories_upstream"] = tu
    se = run.get("storyline_edit")
    if isinstance(se, dict) and isinstance(se.get("beats"), list):   # deck-beat-editor: the person's storyline at gate 1; the engine applies it on approval
        body["storyline_edit"] = {k: se.get(k) for k in ("base", "beats", "by", "at")}
        if isinstance(se.get("proposition"), str) and se["proposition"].strip():   # deck-gate-edits: the person's proposition line
            body["storyline_edit"]["proposition"] = se["proposition"]
    te = run.get("territories_edit")
    if isinstance(te, dict) and isinstance(te.get("territories"), list):   # deck-gate-edits: gate 2's routes in the person's words; applied on approval
        body["territories_edit"] = {k: te.get(k) for k in ("base", "territories", "by", "at")}
    ie = run.get("idea_edit")
    if isinstance(ie, dict) and isinstance(ie.get("line"), str):   # deck-gate-edits: gate 3's line and sentence; applied on approval
        body["idea_edit"] = {k: ie.get(k) for k in ("base", "line", "idea", "by", "at")}
    asks = requests_of(run)
    if asks:   # deck-gate-edits: the person's retry or own idea, each with an id: the engine acts on each once and reports run.human
        body["requests"] = asks
    ia = intake_answers_of(data)
    if ia:   # G1/G2 UAT: the person's answers to the intake questions and supply cards (intake.answers) feed the build (--answers)
        body["intake_answers"] = ia
    dt = deck_type_of(inputs)
    if dt:   # deck-types: the person's pick on the type picker (and any new writing they confirmed): the engine builds that type, not the kind's default
        body["inputs"]["deck_type"] = dt
    stop = inputs.get("stop_at_every_step")
    if stop is not None:   # the straight-through run (engine owner decision 2026-12-05): true holds all three gates; absent lets the engine pass gates 2 and 3
        if not isinstance(stop, bool):
            raise bad("inputs.stop_at_every_step must be true or false")
        body["stop_at_every_step"] = stop
    size = size_of(data)
    if size:   # deck-slide-size: the person's slide size (Start, Review, or the intake card's answer); the engine forwards it as --size
        body["look"] = {"size": {"canvas": size}}
    mp = make_pictures_of(data)
    if mp is not None:   # deck-picture-controls: the gap-fill switch (absent: the engine's default, on)
        body.setdefault("look", {})["make_pictures"] = mp
    lays, lkeys = layouts_of(data)
    if lays:   # G3 57: the person's layout picks (Booth, Layout), with each slide's identity across builds; the engine draws them
        body.setdefault("look", {})["layouts"] = lays
        if lkeys:
            body["look"]["layout_keys"] = lkeys
    cr = picture_cap_raise_of(run)
    if cr is not None:   # the person's one raise of the picture limit: the engine checks it (by, at, usd <= 1.00) and records it once
        body["picture_cap_raise"] = cr
    make = add_slides_of(run)
    if make:   # package 40: the held-back slides the person asked to be made; the engine builds them in, never past 15 presented
        body["add_slides"] = make
    lu, mo, ws = lineup_of(run), move_out_of(run), write_slides_of(run)
    if lu:   # deck-lineup-ui: the line-up the person approved at the storyline sign-off
        body["lineup"] = lu
    if mo:   # deck-lineup-ui: Move out, the presented slides the person sent back beside the deck
        body["move_out"] = mo
    if ws:   # deck-lineup-ui: Add a slide, the slide types the person asked to have written
        body["write_slides"] = ws
    if inputs.get("text_mode") in ("condense", "preserve"):   # the person's choice: condense lets the repair loop move points to the notes and shorten
        body["inputs"]["text_mode"] = inputs["text_mode"]
    if isinstance(data.get("review"), dict) and data["review"]:   # the person's whole review (pictures, picture actions in review.pictures, and pins): the picture step reads it, the engine takes the pins from it
        body["review"] = data["review"]
        if data["review"].get("pinned"):   # the slides the person pinned: the repair loop leaves them alone
            body["inputs"]["review"] = {"pinned": data["review"]["pinned"]}
    vouched = vouched_of(data)
    if vouched:   # editable Deck slides (package 65): I vouch for it on a line, carried in the review so the engine's checks read it
        body["review"] = {**(body.get("review") or {}), "vouched": vouched}
    if excluded:   # deck-simple-page: what the person left out, sent as written (the engine keys its run on it and drops the same)
        body["inputs"]["exclude_upstream"] = excluded
    if fresh:   # deck-simple-page: the parts to write fresh instead of reusing what a source says
        body["inputs"]["fresh_parts"] = [ENGINE_PART[p] for p in fresh]
    rest = inputs.get("rest_fresh")
    if isinstance(rest, str) and re.fullmatch(r"[0-9a-f]{8,32}", rest):   # Write the rest fresh: the stopped build's id (run.error.segment); the engine acts on it once
        body["rest_fresh"] = rest
    approver = str((((inputs.get("pictures") or {}).get("approval") or {}).get("user")) or "")
    if approver:
        body["approver"] = approver
    return DeckJob(jid, TASK, req.handler, req, caps, port=port, body=body)
