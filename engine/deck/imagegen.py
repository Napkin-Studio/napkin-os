"""Pictures for the slots still empty: planning, the subject call's request, the cost cards, making and recording (deck-image-gen).

This module may reach the network (through ``visuals.runway`` and ``visuals.guard``, both injected in tests); ``deck.images`` may not, which is
why the generation lives here. Sai's rules of 17 Nov 2026 are enforced in code, in this order of what a person sees:

1. Stage g (one Claude call per deck writes the subjects) has its own card and runs only on a yes to that card. It counts inside the cap.
2. The picture card shows every prompt in full. A yes is ``--yes-cost <card id>``: the id covers exactly the jobs, models, ratios, cap and
   spend it was made from, so a changed plan has a new id and an old id is refused.
3. Drafts use flash; pro runs only for an approved, guard-checked hero a person asked for. Both are pinned in ``visuals.runway.TIER_MODEL``.
4. Every subject, note and style block passes the allow-list lint (``visuals.lint``: no names, digits, quotes, styles or banned imagery).
5. Client material goes to Runway like it goes to Bedrock (``visuals.policy``, Shrey 26 Nov 2026: Confidential keeps a part out of
   Napkin's own knowledge only), Confidential parts included: stage g reads them and no slot is held for one. Every picture card prints
   that rule.
6. Nothing is remade automatically: a failure, a flag or a Style Pack change reaches a card and waits for a person.

The recorded outputs are ``<stages>/g_image_subjects.json`` (stage g) and ``<stages>/generated.json`` plus ``<stages>/assets/`` (what slice 3's
images pass reads, like frames.json). The API key is read by ``visuals.runway.api_key`` at the first create only.
"""
from __future__ import annotations

import hashlib
import io
import json
import os
import re
import shutil
from pathlib import Path

from visuals import guard as vguard
from visuals import jobs, lint, policy as vpolicy, runway, safety
from visuals import style as vstyle

from . import images, runlog, spec
from . import picture_controls as pc
from . import theme as themes

RAILS_VERSION = "1"
DECK_RAILS = "No recognisable real people or public figures. No charts, graphs, diagrams, numbers or screens with content."
SUBJECT_MAX, PROMPT_MAX = images.SUBJECT_MAX, images.PROMPT_MAX
MODES = ("off", "subjects", "plan", "live", "auto")   # auto: deck-picture-controls, the gap fill within the cap (no card click)
#: The slides whose dominant picture may become a hero: the cover, the idea, and any slide laid out full bleed.
HERO_TYPES = ("title", "idea")
HERO_LAYOUTS = ("full_bleed_statement", "cover_image")
#: What a slot's slide type asks of the composition (the line before the style block).
COMPOSITION = {"title": "Keep the lower third calm and uncluttered.", "appendix": "Keep the left third calm and uncluttered.",
               "real_question": "Keep the left third calm and uncluttered.", "close": "Keep the left third calm and uncluttered.",
               "idea": "Medium shot, one moment.", "audience": "Medium shot, one moment.", "territory": "Medium shot, one moment.",
               "execution": "Wide frame, one clear focal point.", "solution": "Medium shot, one moment.", "product": "Medium shot, one moment.",
               "insight": "Medium shot, one moment."}
#: deck-look step 7 (spec.LOOK_V3): a slot whose layout may set words over its picture (the cover, the idea, the real question) asks for
#: the zone the finder tries first to be calm. Prompt text only: the subjects request keeps COMPOSITION (its request_sha and every
#: recorded subject stay valid), nothing new is asked for or paid, and the finder still measures what comes back (images.text_zone).
TEXT_ZONE_HINT = {"title": "Keep the lower left calm, plain and uncluttered.",
                  "idea": "Medium shot, one moment. Keep the lower left calm, plain and uncluttered.",
                  "real_question": "Keep the left third calm and uncluttered."}
ILLUSTRATION_LINE = "An illustration, not a photograph."


def composition(slide_type: str) -> str:
    """The composition line of a picture's prompt: the text-zone hint under the look (TEXT_ZONE_HINT), else COMPOSITION."""
    if spec.LOOK_V3 and slide_type in TEXT_ZONE_HINT:
        return TEXT_ZONE_HINT[slide_type]
    return COMPOSITION.get(slide_type, "Medium shot, one moment.")
#: Code templates: every word is on the allow-list, so they are the fallback a failed subject lands on and the preview before stage g.
TEMPLATES = {"title": "A quiet morning scene with soft light and a clear subject.", "appendix": "An empty room with soft light and a window.",
             "real_question": "A person at a window, seen from behind, in soft morning light.", "close": "A door open to a bright street in the morning.",
             "idea": "A simple everyday thing in soft light, with a clear focal point.", "audience": "An ordinary kitchen table in the morning, with a cup and a window.",
             "territory": "A calm everyday scene that holds the mood of the idea.", "execution": "A street with a blank wall and soft light.",
             "solution": "A simple everyday thing in soft light, with a clear focal point.", "product": "A simple everyday thing in soft light, with a clear focal point.",
             "insight": "A person at a window, seen from behind, in soft morning light."}
#: The picture role stage g is told per slot (spec.PICTURE_PLAN; prompts/g_scene_cards.md); any other picture slide is an execution.
PICTURE_ROLES = {"title": "cover", "idea": "idea", "audience": "audience", "insight": "insight"}
STAGE_G_FILE = "g_image_subjects.json"
#: The layout library (slice 4) has no layout that draws ONE picture on a territory slide (frames_strip needs all four frames), so a mood picture made for
#: a territory would be paid for and never shown. Until a layout draws it, those slots are held back with that reason. Flip when the library gains one.
TERRITORY_PICTURE_DRAWN = False
#: Test seams (all None in service): a Runway client factory, the stage g call, the guard's post and the poll sleep. Tests set them; nothing else does.
CLIENT_FACTORY = SUBJECTS_CALL = GUARD_POST = SLEEP = None
#: The picture plan's fit check (visuals.fit.check) seam: tests set a fake; None in service.
FIT_CHECK = None
#: The Claude guard's seam: a ``post(url, body)`` in the Ollama reply shape (visuals.guard.ClaudeGuard().post in service). Tests set a fake
#: (deck/tests/conftest.py makes it unavailable by default, so no test reaches a model).
GUARD_CLAUDE = None
#: Which checker looks at a made picture: ``auto`` (unset; the local Ollama model, else Claude Haiku when Ollama is not reachable),
#: ``local`` (Ollama only) or ``claude`` (Claude only). Every choice fails closed: a picture no checker could look at is held for a person.
ENV_GUARD = "NAPKIN_DECK_GUARD"
GUARD_MODES = ("auto", "local", "claude")


class GenError(ValueError):
    """Generation is refused. The message says why and what to do."""


# ---------------------------------------------------------------------------------------------------------- words and anchors

from .bench.checklist import words_sha   # noqa: E402 (the ONE hash of a deck's words: the checklist's)


anchors, anchor_key = images.anchors, images.anchor_key


# ---------------------------------------------------------------------------------------------------------- candidates

def hero_eligible(deck: dict, sid: str, slot: str) -> bool:
    s = deck["slides"].get(sid) or {}
    return slot == "picture" and (s.get("type") in HERO_TYPES or ((s.get("layout") or {}).get("id") in HERO_LAYOUTS))


#: deck-types slice 4: which slides a recipe's ``pictures.generate`` lets generation plan for (None: every picture slide).
GENERATE_TYPES = {"all": None, "cover": ("title",), "none": ()}


def candidate_slots(deck: dict, territories=None, generate: str = "all") -> list:
    """The image slots generation may fill: ``[{sid, slot, aspect, anchor, key, kind}]``. A slot named ``picture`` that is empty. A territory slide
    with no frame at all gets one mood picture slot (kind photo, 4:3); ``frame_n`` slots are never generated. ``generate`` (deck-types: the type's
    recipe, profiles.picture_policy) narrows it: ``cover`` plans the cover only (a credentials deck never gets a generated person or case),
    ``none`` plans nothing (a tender); ``all`` is today. Narrowing only: it never opens a slot, raises the cap or approves anything."""
    anc = anchors(deck, territories)
    only = GENERATE_TYPES.get(generate, None)
    cv = themes.canvas_of(deck)
    out = []
    for sid in deck["order"]:
        s = deck["slides"][sid]
        if spec.picture_of(s)[0] not in spec.PICTURE_SLIDE_TYPES:
            continue
        if only is not None and spec.picture_of(s)[0] not in only:
            continue
        slots = s.setdefault("slots", {}) if s["type"] == "territory" else (s.get("slots") or {})
        if s["type"] == "territory":
            frames = [v for k, v in slots.items() if k.startswith("frame_") and isinstance(v.get("image"), dict)]
            if any(f["image"].get("status") not in ("empty",) for f in frames):
                continue
            if "picture" not in slots:
                slots["picture"] = {"kind": "image", "image": {"kind": "photo", "status": "empty", "aspect": "4:3", "basis": "creative",
                                                               "reason": images.NO_PICTURE_YET}}   # RT1 113: in the person's words, never the process
        for name, v in (s.get("slots") or {}).items():
            im = v.get("image") if isinstance(v, dict) and v.get("kind") == "image" else None
            if not im or im.get("status") != "empty" or im.get("removed") or not name.startswith("picture") or im.get("kind") in ("frame", "screenshot", "logo"):
                continue   # removed: a person took the picture off (deck-picture-controls); the gap fill never refills it
            if pc.no_room(im):
                continue   # package 49: the slide has no room for a picture (hold_no_room): never planned, carded or paid for
            if (im.get("from") or {}).get("kind") in ("upload", "territory_frame", "brand", "production"):   # production: a rights-pending pull leaves the plan too
                continue
            aspect = images.slot_aspect(im["aspect"], spec.picture_of(s)[0], name, cv)   # deck-slide-size: the bleed at 4:3 / A4 is made 3:2; 16:9 as declared
            out.append({"sid": sid, "slot": name, "aspect": aspect, "anchor": anc[sid], "key": anchor_key(anc[sid], name), "kind": im.get("kind") or "photo"})
    return out


def hold_no_room(deck: dict, territories, generate: str, plan_fn) -> list:
    """Package 49: before anything is planned, carded or paid for, the layout plan (free, in code) is asked where each empty picture slot would
    go if its picture were made. A slot whose slide the plan sets without a picture (the words leave no room beside one, even with points in
    the notes) keeps its empty slot with pc.NO_ROOM as its reason, so candidate_slots never offers it and the picture line says why.
    ``plan_fn(deck) -> planned deck`` is the build's own layout plan. Returns ``[{slide, slot, message}]``."""
    import copy   # noqa: PLC0415
    from . import layouts   # noqa: PLC0415
    # a territory's mood picture keeps its own hold (TERRITORY_PICTURE_DRAWN: the plan lists it as held, with its reason)
    cands = [c for c in candidate_slots(deck, territories, generate) if deck["slides"][c["sid"]]["type"] != "territory"]
    if not cands:
        return []
    trial = copy.deepcopy(deck)
    for c in cands:   # as the image step would leave them: planned, from generated (layouts.picture_source)
        trial["slides"][c["sid"]]["slots"][c["slot"]]["image"].update(status="planned", **{"from": {"kind": "generated"}})
    planned = plan_fn(trial)
    lib = layouts.load()
    held = []
    for c in cands:
        lid = ((planned["slides"].get(c["sid"]) or {}).get("layout") or {}).get("id") or "flow"
        if lid in lib and c["slot"] in dict(layouts.image_slots(lib[lid])):
            continue
        why = pc.NO_ROOM_REASON.format(lid=lid)
        deck["slides"][c["sid"]]["slots"][c["slot"]]["image"]["reason"] = why[:images.REASON_MAX]
        held.append({"slide": c["sid"], "slot": c["slot"], "message": why})
    return held


# ---------------------------------------------------------------------------------------------------------- the stage g request

def askable(deck: dict, cands: list) -> list:
    """The candidates stage g is asked about: a slot that cannot be drawn (see TERRITORY_PICTURE_DRAWN) is not paid for."""
    return [c for c in cands if TERRITORY_PICTURE_DRAWN or deck["slides"][c["sid"]]["type"] != "territory"]


def creative_blocks(slide: dict) -> list:
    """The words stage g may read from a slide: creative or proposal blocks only (no evidence, quote, figure or cited fact). A block from a part
    marked Confidential is read like any other (owner, 26 Nov 2026)."""
    out = []
    for b in slide.get("blocks") or []:
        if b.get("basis") not in ("creative", "proposal") or b.get("refs") or b.get("kind") in ("quote", "stat", "table", "chart", "copy") or b.get("internal"):
            continue
        txt = " ".join(x for x in (b.get("text"), " ".join(" ".join(map(str, r)) for r in b.get("items") or [] if isinstance(r, (list, tuple)))) if x).strip()
        if txt:
            out.append(txt[:400])
    return out


def own_words(slide: dict) -> list:
    """The words stage g may read from a slide: its creative blocks, and on an insight slide (deck-type-flows step 6) also its own tension
    and the line under it (statement and text blocks), which are drawn from the evidence and so carry refs. Never a quote, a figure, a
    table, a chart, copy, an internal or a meta line: the picture shows the moment the slide names, never a fact from it. The scene lint
    still reads every word stage g writes back."""
    out = creative_blocks(slide)
    if slide.get("type") != "insight":
        return out
    for b in slide.get("blocks") or []:
        if b.get("kind") not in ("statement", "text") or b.get("internal") or b.get("basis") == "meta":
            continue
        txt = str(b.get("text") or "").strip()
        if txt and txt[:400] not in out:
            out.append(txt[:400])
    return out


def subject_request(deck: dict, inp, territories, cands: list, banned: list) -> dict:
    """What stage g is sent: per slot the slide type and title, its creative blocks, the territory's sketch and mood, the setting hint from
    the brief's tone and world, the aspect and the composition role; and the banned imagery."""
    v = (inp.brief.get("tone_world_assets") or {}).get("value")
    tone = (v if isinstance(v, str) else " ".join(map(str, v)) if isinstance(v, list) else "")[:300]
    tmap = {t.get("id"): t for t in territories or []}
    slots = []
    for c in cands:
        s = deck["slides"][c["sid"]]
        row = {"key": c["key"], "slide_type": s["type"], "title": s.get("title") or "", "aspect": c["aspect"],
               "role": COMPOSITION.get(s["type"], "Medium shot, one moment."), "blocks": own_words(s)}
        t = tmap.get(c["anchor"]["ref"]) if s["type"] == "territory" else None
        if t:
            row["sketch"] = str(t.get("sketch") or "")[:400]
            row["mood"] = str(t.get("mood") or "")[:200]
        slots.append(row)
    out = {"slots": slots, "setting": tone, "banned_imagery": banned}
    if spec.PICTURE_PLAN:   # the picture plan: the deck's scene brief (market, setting, category, audience, key visual, the 'not' list)
        out["scene"] = scene_for(deck)
        for row, c in zip(slots, cands):
            row["picture_role"] = PICTURE_ROLES.get(deck["slides"][c["sid"]]["type"], "execution")
            if row["picture_role"] == "execution":
                row["format"] = str(deck["slides"][c["sid"]].get("title") or "")[:60]
    return out


def scene_for(deck: dict) -> dict:
    """The deck's scene brief (deck.scene.scene_brief, kept in deck.meta.scene by run_deck). No Confidential deny-list here: client material
    reaches the picture tools as it reaches Bedrock (#369), and the scene lint keeps hard rules only (#374)."""
    return dict((deck.get("meta") or {}).get("scene") or {})


def sourced_numbers(deck: dict, inp) -> set:
    """The numbers a picture prompt may hold (owner decision, 29 Nov 2026): every number the deck's inputs state, the same corpus the figure
    guard and numbers_trace read (validate.number_corpus). Empty when it cannot be read, so every number is refused."""
    from . import validate   # noqa: PLC0415
    try:
        return set(validate.number_corpus(deck, inp))
    except (AttributeError, KeyError, TypeError):
        return set()


def _names_deny(ctx) -> dict:
    """The per-brief names deny-list for the scene lint (deck.meta.scene_names, written by run_deck) and the run's own names."""
    return lint.name_words(list((ctx.deck.get("meta") or {}).get("scene_names") or []) + list(ctx.names or []))


def request_sha(req: dict) -> str:
    return hashlib.sha256(json.dumps(req, sort_keys=True, ensure_ascii=False).encode()).hexdigest()[:12]


def row_sha(req: dict, row: dict) -> str:
    """One slot's part of a stage g request, with what every slot shares (setting, banned imagery, scene): the gap fill keeps a subject while
    this is unchanged, whatever other slots are asked about later (deck-picture-controls: never pay twice for an unchanged request)."""
    return request_sha({"row": row, **{k: req.get(k) for k in ("setting", "banned_imagery", "scene")}})


def fill_subjects(stages: Path, req: dict) -> dict | None:
    """The recorded stage g when it holds a subject for every slot ``req`` asks about, each written for the same row (row_sha); else None."""
    p = Path(stages) / STAGE_G_FILE
    try:
        obj = json.loads(p.read_text())
    except (OSError, ValueError):
        return None
    have, subj = obj.get("rows_sha") or {}, obj.get("subjects") or {}
    if all(r["key"] in subj and have.get(r["key"]) == row_sha(req, r) for r in req["slots"]):
        return obj
    return None


def load_subjects(stages: Path, req: dict | None = None) -> dict | None:
    """The recorded stage g, or None. With ``req`` it must have been made for these inputs (its request hash): a recording for other words is
    stale and counts as missing, so a card asks again."""
    p = Path(stages) / STAGE_G_FILE
    if not p.is_file():
        return None
    obj = json.loads(p.read_text())
    if obj.get("stage") != "g" or not isinstance(obj.get("subjects"), dict):
        raise GenError(f"{p} is not a stage g file")
    if req is not None and obj.get("request_sha") != request_sha(req):
        return None
    return obj


# ---------------------------------------------------------------------------------------------------------- the style and safe messaging

def check_models(style) -> None:
    """The tiers are pinned in code: a Style Pack whose models map differently (draft to pro, anything else) is refused at plan time."""
    if dict(style.models) != dict(runway.TIER_MODEL):
        raise GenError(f"the Style Pack maps models {dict(style.models)}; pictures use only {dict(runway.TIER_MODEL)}. Fix the pack: a pack cannot change the tiers")


def safe_state(inp, deck: dict, review: dict | None) -> dict:
    """``{applies, packs, banned, reviewed, reason}``: banned imagery always applies; on a deck a safe-messaging pack applies to, nothing is
    made until ``review.safe_messaging`` {by, at, packs, words_sha, banned_sha} matches the deck's current words and banned list."""
    from . import validate
    packs = [p for p in validate.packs_for(inp) if p.get("banned_imagery")]
    banned = list(dict.fromkeys(b["text"] for p in packs for b in p["banned_imagery"]))
    out = {"applies": bool(packs), "packs": sorted(p["id"] for p in packs), "banned": banned, "reviewed": None, "reason": None}
    if not packs:
        return out
    rec = ((review or {}).get("safe_messaging") if isinstance(review, dict) else None) or {}
    now = {"packs": out["packs"], "words_sha": words_sha(deck), "banned_sha": safety.banned_sha(banned)}
    if images.APPROVER.match(str(rec.get("by") or "")) and rec.get("at") and all(rec.get(k) == v for k, v in now.items()):
        out["reviewed"] = {"by": rec["by"], "at": rec["at"]}
    else:
        out["reason"] = "needs a person's review of this sensitive brief first"
    return out


def record_safe_review(review: dict, inp, deck: dict, by: str, at: str | None = None) -> dict:
    """The CLI stand-in (--images-reviewed --by human:<id>): records the CURRENT hashes in ``review.safe_messaging``."""
    if not images.APPROVER.match(by or ""):
        raise GenError("--images-reviewed needs --by human:<id>: only a person reviews a sensitive brief")
    st = safe_state(inp, deck, None)
    if not st["applies"]:
        raise GenError("no safe-messaging pack applies to this deck: there is nothing to review")
    review["safe_messaging"] = {"by": by, "at": at or jobs.now(), "packs": st["packs"], "words_sha": words_sha(deck), "banned_sha": safety.banned_sha(st["banned"])}
    return review


# ---------------------------------------------------------------------------------------------------------- prompts

def clause(subject: str) -> str:
    first = re.split(r"[,;.]", subject, 1)[0].strip()
    return first[:110] or subject[:110]


#: A common word a brief used as a name (the names deny-list keeps it, lint.names_used): the plain word a rescued brief says instead, so the
#: scene keeps its place and things ('office' -> 'workplace'). Anything else on the deny-list is a name and is taken out.
NAME_SWAPS = {"office": "workplace", "cold": "chilled", "warm": "soft", "shop": "store", "category": "kind", "red": "deep red",
              "include": "with", "sampling": "tasting", "rivals": "others", "unhurried": "slow"}
#: The words that place a picture in time and space, read from the slide's own lines for the last-resort scene.
_WHEN = ("dawn", "morning", "midday", "lunchtime", "afternoon", "evening", "dusk", "night", "commute", "weekend")
_WHERE = {"desk": "at a desk", "office": "at a desk", "hybrid": "at a desk", "kitchen": "in a kitchen", "commute": "on the way to work",
          "train": "on a train", "gym": "in a gym", "cafe": "in a cafe", "street": "on a street", "home": "at home", "shop": "in a store",
          "store": "in a store", "garden": "in a garden"}


def scrub(text: str, names: dict | None = None) -> str:
    """``text`` with what the scene lint refuses taken out, keeping the scene: digits and ranges dropped ('aged 25-40'), number words made
    word-free ('two or more coffees' -> 'a few coffees', 'one' -> 'a', 'half-drunk' dropped), the brief's names out (a client, a brand,
    a place: with its 'in' or 'at'; a person who acts becomes 'a person'), a common word the brief used as a name swapped (NAME_SWAPS)."""
    nm = names or {"words": set(), "phrases": []}
    t = lint.plain(str(text or ""))
    t = re.sub(r"\b(?:aged\s+|age\s+|ages\s+)?\d[\d,.]*(?:\s*(?:-|to|–)\s*\d[\d,.]*)?%?", " ", t, flags=re.I)
    nums = "|".join(sorted(lint.NUMBER_WORDS, key=len, reverse=True))
    t = re.sub(rf"(?<![\w'])(?:[\w']+-)*(?:half|quarter)(?:-[\w']+)*(?![\w'])", " ", t, flags=re.I)
    many = "|".join(sorted(lint.NUMBER_WORDS - {"one"}, key=len, reverse=True))   # 'one glass' is one thing: 'a glass', never 'a few glass'
    t = re.sub(rf"\b(?:(?:{many})(?:\s+or\s+(?:more|fewer|less))?|one\s+or\s+(?:more|fewer|less))(?=\s+\w+s\b)", "a few", t, flags=re.I)
    t = re.sub(r"\bone\b", "a", t, flags=re.I)
    t = re.sub(rf"\b(?:{nums})\b", " ", t, flags=re.I)
    words = set(nm.get("words") or ())

    def is_name(w):
        toks = lint.tokens(w)
        return any(x in words or (x.endswith("s") and x[:-1] in words) for x in toks if len(x) >= 3) or \
            any(re.search(rf"\b{re.escape(ph)}\b", " ".join(toks)) for ph in nm.get("phrases") or ())

    out = []
    for w in re.findall(r"\S+", t):
        core = re.sub(r"^[^\w]+|[^\w]+$", "", w)
        if core and is_name(core):
            low = core.lower()
            swap = next((NAME_SWAPS[x] for x in lint.tokens(low) if x in NAME_SWAPS), None)
            if swap and all(x in NAME_SWAPS or len(x) < 3 for x in lint.tokens(low)):
                out.append(w.replace(core, swap.capitalize() if core[:1].isupper() and not out else swap))
                continue
            out.append(w.replace(core, "\x00"))
        else:
            out.append(w)
    t = " ".join(out)
    t = re.sub(r"\b(?:in|at|from|near|of|by|with|for)\s+\x00(?:[,]?\s*(?:and|or|,)?\s*\x00)*[,]?", " ", t, flags=re.I)
    t = re.sub(r"^\s*\x00(?:\s*\x00)*(?='s)?(?:'s)?(?=\s+\w+s\b)", "A person", t)   # a named person who acts
    t = re.sub(r"\x00(?:'s)?", " ", t)
    t = re.sub(r"\s+([,.;:])", r"\1", " ".join(t.split()))
    t = re.sub(r"([,;])\s*([,;.])", r"\2", t).strip(" ,;")
    return (t[:1].upper() + t[1:]) if t else ""


def slide_scene(slide: dict, slide_type: str, names: dict | None = None) -> list:
    """The last-resort scenes from the slide's OWN words (never a fixed generic scene): for the audience, its first line (who) with the
    moment and the place its lines name ('in the afternoon, at a desk'); for any other slide, its first line or its title the same way.
    Best first; the caller keeps the first the lint passes."""
    lines = [str(b.get("text") or "") for b in slide.get("blocks") or [] if b.get("kind") in ("text", "bullets", "statement", "copy", "small") and b.get("text")]
    title = str(slide.get("title") or "")
    every = " ".join([title, *lines]).lower()
    when = next((w for w in _WHEN if w in every), None)
    where = next((v for k, v in _WHERE.items() if re.search(rf"\b{k}", every)), None)
    heads = ([lines[0]] if lines else []) + ([title] if title else []) + lines[1:2]
    out = []
    for h in heads:
        who = scrub(re.split(r"(?<=[.;:])\s", h, 1)[0], names).rstrip(".:;, ")
        if len(who.split()) < 3:
            continue
        who = re.sub(r"^(?:Our|Their|Your)\s+", "", who)
        low = who.lower()   # a time or a place the line already names is not said twice ('every morning, in the morning')
        moment = ", ".join(x for x in ((None if not when or re.search(rf"\b{when}", low) else f"on the {when}" if when in ("commute", "weekend") else f"in the {when}"),
                                       None if not where or where.split()[-1] in low else where) if x)
        out.append(f"{who[:1].upper() + who[1:]}{', ' + moment if moment else ''}. A single moment, seen as it happens.")
    return out


def rescue_subject(subject: str, why: str, check, slide_type: str, names: dict | None = None, slide: dict | None = None) -> tuple:
    """A refused brief made usable (deck-picture-controls, the gap fill and Try again): first the brief itself, scrubbed (scrub: numbers made
    word-free, the brief's names out or swapped), then each word the lint still quotes taken out (up to three times); else a scene from the
    slide's own words (slide_scene); only then the slide type's code template. ``check(text) -> reason or None``. Returns ``(subject,
    'stripped' | 'slide' | 'template')`` or ``(None, None)`` when nothing passes."""
    cur = " ".join(str(subject or "").split())
    if cur:
        cleaned = scrub(cur, names)
        reason = check(cleaned) if cleaned else why
        if cleaned and not reason:
            return cleaned[:SUBJECT_MAX], "stripped"
        cur = cleaned or cur
        for _ in range(3):   # banned imagery a subject only names to rule out ('not dripping taps as guilt'): the prompt's 'Never show' says it
            b = re.search(r"names banned imagery \((.{1,80})\)$", reason or "")
            nxt = re.sub(rf",?\s*\b(?:not|no|never|without)\s+(?:any\s+)?{re.escape(b.group(1))}s?\b", "", cur, flags=re.I) if b else cur
            nxt = re.sub(r"\s+([,.;])", r"\1", " ".join(nxt.split())).strip(" ,;").replace("..", ".")
            if nxt == cur:
                break
            cur, reason = nxt, check(nxt)
            if not reason:
                return cur[:SUBJECT_MAX], "stripped"
        for _ in range(3):
            m = re.search(r"'([^']{1,40})'", reason or "")
            if not cur or not m:
                break
            w = re.escape(m.group(1))   # the word, or a hyphenated compound holding it ('half-drunk'), never a longer word ('phone' for 'one')
            nxt = re.sub(r"(?<![\w'])(?:[\w']+-)*" + w + r"(?:-[\w']+)*(?![\w'])", "", cur, flags=re.I)
            nxt = re.sub(r"\s+([,.;])", r"\1", " ".join(nxt.split())).strip(" ,;")
            if nxt == cur or len(nxt.split()) < 4:
                break
            cur, reason = nxt, check(nxt)
            if not reason:
                return cur[:SUBJECT_MAX], "stripped"
    for t in slide_scene(slide or {}, slide_type, names):
        if not check(t):
            return t[:SUBJECT_MAX], "slide"
    t = TEMPLATES.get(slide_type, TEMPLATES["territory"])
    return (t, "template") if not check(t) else (None, None)


#: Package 47 (owner, 2026-12-06): the scene-lint refusals a rewrite in code may fix, outside the gap fill too: a client, brand or person
#: of the brief, a brand word, a capital read as a name, or a number no input states. Banned imagery, a style of someone, a quotation mark
#: and a character outside ASCII are never rewritten: those keep the slot without a picture.
REWRITABLE = re.compile(r"names the client|is a brand name|capital in mid-sentence|is a number|holds a digit")


def rewrite_scene(subject: str, why: str, check, names: dict | None = None) -> str | None:
    """A refused scene rewritten in code (package 47): the names and number words taken out of the scene's own text, its setting, mood and
    things kept (rescue_subject's ``stripped`` step only, never a scene from elsewhere or a code template), then linted again by ``check``.
    The rewritten scene, or None when it still does not pass. Nothing is sent before it passes the same lint."""
    fixed, how = rescue_subject(subject, why, check, "", names, None)
    return fixed if fixed and how == "stripped" and not check(fixed) else None


def rescued_card(card: dict, check, names: dict | None = None) -> dict:
    """A refused scene card's fields made as clean as its rewritten scene (package 47): the key visual and the setting scrubbed of the brief's
    names and number words, each kept only when ``check`` passes it; the 'not' list kept as written (it names what must not be seen). The
    fit check reads this card; a correction line quoting it is linted again before it is sent."""
    out = {}
    for f in ("key_visual", "setting"):
        t = scrub(str(card.get(f) or ""), names).rstrip(".")
        if t and not check(t):
            out[f] = t[:1].lower() + t[1:]
    if card.get("must_not"):
        out["must_not"] = [str(x) for x in card["must_not"]]
    return out


def alt_for(subject: str, kind: str, names=()) -> str:
    return images.make_alt(f"{'Illustration' if kind == 'illustration' else 'Photo'}: {clause(subject)}", names)


def assemble_prompt(subject: str, composition: str, style_text: str, kind: str = "photo") -> str:
    parts = [subject.strip(), composition, ILLUSTRATION_LINE if kind == "illustration" else "", style_text, style_text and vstyle.GUARD_RAILS, DECK_RAILS]
    p = " ".join(" ".join(x for x in parts if x).split())
    if len(p) > PROMPT_MAX:
        raise GenError("the assembled prompt is over 2400 characters: shorten the Style Pack's words")
    return p


#: The labelled parts of a Style Pack block (visuals.style.style_block), named in a refusal so the person knows which words to fix.
_STYLE_PARTS = re.compile(r"(?=\b(?:Look|Palette|Finish|This, not that|Never show):)")
_STYLE_PART_NAMES = {"Look": "its look", "Palette": "its palette", "Finish": "its finish", "This, not that": "its 'this, not that' words",
                     "Never show": "its 'never show' words (the banned imagery, the Style Pack's and the Brand Clan's)"}


def style_text_for(style, banned: list) -> str:
    """The Style Pack block, with ``Never show:`` over every banned imagery; linted as a whole, with its possessives and contractions
    unapostrophed as the scene lint reads them (UAT 2026-12-12 #108: 'other companies' logos' in a Brand Clan's banned imagery read as a
    quotation mark and stopped the build). A failure names the part of the pack whose words to fix."""
    block = vstyle.style_block(style, banned)
    why = lint.lint_text(lint.unapostrophe(block), banned=[], allow=banned)
    if why:
        part = next((p for p in _STYLE_PARTS.split(block) if p.strip() and lint.lint_text(lint.unapostrophe(p), banned=[], allow=banned)), "")
        head = part.split(":", 1)[0].strip() if ":" in part else ""
        where = f" ({_STYLE_PART_NAMES[head]})" if head in _STYLE_PART_NAMES else ""
        raise GenError(f"the Style Pack's words cannot go to a picture model{where}: {why}. A person fixes the pack; nothing was sent")
    return block


# ---------------------------------------------------------------------------------------------------------- the plan

class Ctx:
    """Everything one run of the image step reads. Built by run_deck; tests build it directly."""

    def __init__(self, deck, inp, territories, style, stages, cache, ledger, deck_id, review=None, approver=None, cap_usd=None, subjects=None,
                 banned_extra=(), territory_usd=0.0, names=(), generate: str = "all", only=None, fill: bool = False, extra_refs=(), palette: str = "",
                 cap_raise_usd: float = 0.0, cap_raise: dict | None = None):
        self.deck, self.inp, self.territories, self.style = deck, inp, territories or [], style
        self.stages, self.cache, self.ledger, self.deck_id = Path(stages), Path(cache), ledger, deck_id
        self.review, self.approver, self.subjects = review or {}, approver, subjects
        self.cap = pc.deck_cap(cap_usd, cap_raise_usd)   # deck-picture-rule: the deck's one recorded raise, never past pc.CAP_CEILING_USD
        self.cap_raise_line = pc.raise_line(cap_raise)   # the raise in words on every cost card (who, when, from, to); None without one
        self.banned_extra, self.territory_usd, self.names = list(banned_extra), territory_usd, list(names)
        self.generate = generate if generate in GENERATE_TYPES else "all"   # deck-types: the recipe's picture policy (narrowing only)
        self.manifest = jobs.load_manifest(self.cache)
        # deck-picture-controls: ``only`` (anchor keys) narrows planning to the short slots; ``fill`` is the gap fill (auto mode: Production's
        # models, the reference frames ``extra_refs`` [(sha256, data uri)], the palette words on brand work, no card click, no fit check).
        self.only = set(only) if only is not None else None
        self.fill, self.extra_refs, self.palette = bool(fill), list(extra_refs or ())[:3], palette or ""


def decisions(review: dict, approver: str | None) -> dict:
    """The person's latest decision per asset: ``review.assets.<asset id>`` and the older ``review.images.<slide>.<slot>`` entry (read as one more
    decision for the asset it names). Only the approver's count. ``{asset id: {decision, by, at, note, slide, slot}}``."""
    out = {}

    def take(aid, d, slide=None, slot=None):
        if not (isinstance(d, dict) and aid and approver and images.APPROVER.match(approver) and d.get("by") == approver and d.get("at")
                and d.get("decision") in spec.IMAGE_DECISIONS):
            return
        if aid not in out or str(d["at"]) >= str(out[aid]["at"]):
            out[aid] = {**{k: d[k] for k in ("decision", "by", "at", "note") if d.get(k)}, "slide": slide or d.get("slide"), "slot": slot or d.get("slot")}
    r = review if isinstance(review, dict) else {}
    for aid, d in (r.get("assets") or {}).items():
        take(aid, d)
    for sid, slots in (r.get("images") or {}).items():
        for slot, d in (slots or {}).items():
            if isinstance(d, dict):
                take(d.get("asset"), d, sid, slot)
    return out


def asset_id(sha: str) -> str:
    return "img_" + sha[:12]


def slot_jobs(manifest: dict, key: str, tier: str) -> list:
    return [(k, j) for k, j in (manifest.get("jobs") or {}).items() if j.get("tier") == tier and key in (j.get("slots") or [])]


def plan_candidates(ctx: Ctx) -> list:
    """The empty slots generation plans for: every candidate, or under the picture plan the 3 to 7 that earn a picture (deck.scene.slots_for).
    make_plan and run_subjects both read this, so stage g's recorded request is the one the plan looks for."""
    cands = candidate_slots(ctx.deck, ctx.territories, ctx.generate)
    if getattr(ctx, "only", None) is not None:   # deck-picture-controls: the gap fill plans the short slots only, every one of them
        return [c for c in cands if c["key"] in ctx.only]
    if spec.PICTURE_PLAN:
        from . import scene as scn   # noqa: PLC0415
        cands = scn.slots_for(ctx.deck, cands)
    return cands


def make_plan(ctx: Ctx, mode: str = "plan", hero: list | None = None, remake_style: bool = False, remake: list | None = None) -> dict:
    """The whole decision, with no network: which slots are made already, which go on a card, which are held back and why, the prompts in full.
    ``remake``: ``SLIDE.SLOT`` names a person asked to make again (--remake): each goes on the card as a new attempt, from the recorded subject.
    Returns the plan (also what plan.json holds)."""
    deck, inp = ctx.deck, ctx.inp
    remake = {str(x) for x in (remake or ())}
    check_models(ctx.style)
    safe = safe_state(inp, deck, ctx.review)
    banned = list(dict.fromkeys([*safe["banned"], *ctx.style.banned_imagery, *ctx.banned_extra]))
    nums = sourced_numbers(deck, inp)   # owner, 29 Nov 2026: a number in a prompt passes only when the deck's inputs state it
    cands = plan_candidates(ctx)
    req = subject_request(deck, inp, ctx.territories, askable(deck, cands), banned)
    rec = ctx.subjects if ctx.subjects is not None else (fill_subjects(ctx.stages, req) if getattr(ctx, "fill", False) else load_subjects(ctx.stages, req))
    style_text = style_text_for(ctx.style, banned)
    refs = [r.sha256 for r in vstyle.sendable(ctx.style)] + [sha for sha, _ in getattr(ctx, "extra_refs", [])]   # the gap fill's Production frames
    palette = ctx.palette if getattr(ctx, "fill", False) and ctx.palette and not lint.lint_text(ctx.palette, banned) else ""
    dec = decisions(ctx.review, ctx.approver)
    plan = {"version": 1, "deck_id": ctx.deck_id, "rails_version": RAILS_VERSION, "words_sha": words_sha(deck), "style": {"hash": ctx.style.hash, "source": ctx.style.source},
            "safe_messaging": {k: safe[k] for k in ("applies", "packs", "reviewed")}, "stage_g": {"recorded": rec is not None, "request_sha": request_sha(req)},
            "cap_usd": ctx.cap, "slots": {}, "banned_imagery": banned,
            "client_to_runway": {"label": vpolicy.label()}}
    if mode == "subjects" or rec is None:   # before stage g exists the prompts are code templates, marked as a preview
        subj = {}
    else:
        subj = rec["subjects"]
    held_style = (deck["meta"].get("style_hold") or {}).get("reason")
    for c in cands:
        s = deck["slides"][c["sid"]]
        row = {"slide": c["sid"], "slot": c["slot"], "anchor": c["anchor"], "key": c["key"], "aspect": c["aspect"], "tier": "draft", "status": "planned",
               "references_sent": len(refs)}
        plan["slots"][c["key"]] = row
        if held_style:
            row.update(status="held", reason=f"the Style Pack could not be read: {held_style}"[:300])
            continue
        if safe["applies"] and not safe["reviewed"]:
            row.update(status="held", reason=safe["reason"])
            continue
        if s["type"] == "territory" and not TERRITORY_PICTURE_DRAWN:
            row.update(status="held", reason="no layout draws one picture on a territory slide yet, so it would be paid for and not shown")
            continue
        # a picture that exists already, and a person's decision on it
        prior = [(k, j) for k, j in slot_jobs(ctx.manifest, c["key"], "draft") if jobs.state(j, ctx.cache) == "saved"]
        cur, note = None, None
        if prior:
            k, j = sorted(prior, key=lambda kj: kj[1].get("created_at") or "")[-1]
            d = dec.get(asset_id(j["sha256"]))
            if d and d["decision"] == "remove":
                row.update(status="rejected", reason="a person asked to remove this picture", job=k)
                continue
            if d and d["decision"] == "replace":
                note = d.get("note")
                row.update(replacing=asset_id(j["sha256"]))
            elif f"{c['sid']}.{c['slot']}" in remake or c["key"] in remake:
                row.update(replacing=asset_id(j["sha256"]), remake="asked by a person (--remake)")
            else:
                cur = (k, j)
        if cur:
            stale = cur[1].get("style_hash") not in (None, ctx.style.hash)
            if not (stale and remake_style):
                row.update(status="made", job=cur[0], style_hash=cur[1].get("style_hash"))
                if stale:
                    row.update(optional="made with another Style Pack: add --remake-style to make it again")
                continue
        attempts = len([1 for _, j in slot_jobs(ctx.manifest, c["key"], "draft")   # a job that may be charged (unknown) or is running keeps its attempt number, so it is seen again
                        if j.get("style_hash") in (None, ctx.style.hash) and jobs.state(j, ctx.cache) in ("saved", "failed")])
        if attempts >= jobs.DRAFT_MAX_ATTEMPTS:
            row.update(status="held", reason="two pictures were already tried for this slot: a person decides (no automatic retry)")
            continue
        got = (subj.get(c["key"]) or {}) if subj else {}
        kind = got.get("kind") if got.get("kind") in ("photo", "illustration") else c["kind"]
        subject = str(got.get("subject") or "")[:SUBJECT_MAX]
        source = "stage_g"
        if spec.PICTURE_PLAN:   # the scene lint (hard rules only); a refused card was re-asked once already: no picture, never a fallback
            why = lint.lint_scene(subject, banned, _names_deny(ctx), numbers=nums) if subject else (got.get("refused") or "no subject yet")
            if why and getattr(ctx, "fill", False) and (subject or got.get("refused") or rec is not None):
                # deck-picture-controls (Sai, 2026-12-01): the gap fill does not end on a refused brief. After stage g's one re-ask, the
                # refused words are taken out of the brief, else the slide type's code template is used; only if both fail is the slot held
                fixed, how = rescue_subject(subject or got.get("refused_subject") or "", why,
                                            lambda t: lint.lint_scene(t, banned, _names_deny(ctx), numbers=nums), s["type"], _names_deny(ctx), s)
                if fixed:
                    row.update(subject_refused=why, subject_rescued=how)
                    subject, source, why = fixed, how, None
            elif why and REWRITABLE.search(why) and (subject or got.get("refused_subject")):
                fixed = rewrite_scene(subject or got.get("refused_subject") or "", why,
                                      lambda t: lint.lint_scene(t, banned, _names_deny(ctx), numbers=nums), _names_deny(ctx))
                if fixed:
                    row.update(subject_refused=why, subject_rescued="stripped")
                    subject, source, why = fixed, "stripped", None
            if why:
                row.update(status="held", reason=("no picture: the scene was refused (" + why + ")") if subject or got.get("refused") else "no scene card yet: stage g writes it",
                           **({"subject_refused": why} if subject or got.get("refused") else {}))
                continue
            row["card"] = {k: got.get(k) for k in ("key_visual", "setting", "must_not") if got.get(k)}
            if row.get("subject_rescued") and got.get("refused_card"):   # package 47: the refused card, rewritten like its scene, for the fit check
                row["card"] = rescued_card(got["refused_card"], lambda t: lint.lint_scene(t, banned, _names_deny(ctx), numbers=nums), _names_deny(ctx))
            if spec.MOCKUPS and s["type"] == "execution":   # an execution's picture fills its ad: the fit check also asks it is not an ad itself
                row["card"].update(role="execution", format=str(s.get("title") or "")[:60])
        why = None if spec.PICTURE_PLAN else (lint.lint_text(subject, banned, numbers=nums) if subject else "no subject yet")
        if why:
            source = "template"
            if subj and subject:   # a subject was written and refused: never a silent fallback, the card and report.json say so
                row.update(subject_refused=why)
            ts = ""
            if spec.PITCH_READY:   # pitch-ready: before any code template, a subject drawn from the chosen territory (lint-checked the same way)
                from . import pitch_ready   # noqa: PLC0415
                own = next((t for t in ctx.territories if t.get("id") == c["anchor"]["ref"]), None) if s["type"] == "territory" else None
                ts = pitch_ready.territory_subject(s, own or pitch_ready.chosen_territory(ctx.territories, deck), banned, numbers=nums)
            if ts:
                source, subject = "territory", ts
            else:
                subject = TEMPLATES.get(s["type"], TEMPLATES["territory"])
            if lint.lint_text(subject, banned, numbers=nums):
                row.update(status="held", reason="no safe subject could be written for this slot")
                continue
        if note:
            nwhy = lint.lint_text(note, banned, numbers=nums)
            if nwhy:
                row.update(status="held", reason=f"the Replace note was refused: {nwhy}")
                continue
            subject = f"{subject} Change: {note.strip().rstrip('.')}."[:SUBJECT_MAX + 120]
        comp = composition(s["type"])
        if palette and s["type"] in pc.BRAND_WORK_TYPES:   # Production's BrandChoice: the palette as accents on brand work only
            comp = f"{comp} {palette}"
        prompt = assemble_prompt(subject, comp, style_text, kind)
        ratio = runway.snap(c["aspect"], runway.TIER_MODEL["draft"], runway.TIER_SIZE["draft"])
        attempt = attempts + 1
        jk = runway.request_key(runway.TIER_MODEL["draft"], ratio, prompt, refs, f"{RAILS_VERSION}:{c['key']}", attempt)   # the slot is part of the request: two slots never share one picture
        row.update(subject=subject, subject_source=source, kind=kind, prompt=prompt, ratio=ratio, model=runway.TIER_MODEL["draft"], job=jk, attempt=attempt,
                   preview=(rec is None))
    if getattr(ctx, "fill", False):
        fill_models(ctx, plan, refs)
    # hero jobs, only when a person asked and everything holds
    plan["heroes"] = hero_plan(ctx, plan, hero or [], dec, refs, style_text)
    return plan


def fill_models(ctx: Ctx, plan: dict, refs: list) -> None:
    """The gap fill's model per planned slot, in plan order (deck-picture-controls): Production's generate op, Gemini 3 Pro, falling back to
    Gemini 3.1 Flash when only Flash fits under the cap (picture_controls.fill_model). The job key follows the model, so a slot made once is
    never made again for the same request."""
    running = jobs.spent_usd(ctx.manifest, ctx.ledger)
    for r in plan["slots"].values():
        if r["status"] != "planned":
            continue
        m = pc.fill_model(ctx.cap - running) or pc.OPS["generate"]["model"]
        ratio = runway.snap(r["aspect"], m, "1K")
        r.update(model=m, ratio=ratio, job=runway.request_key(m, ratio, r["prompt"], refs, f"{RAILS_VERSION}:{r['key']}", r["attempt"]), fill=True)
        running += pc.usd_for(m)


def hero_plan(ctx: Ctx, plan: dict, asked: list, dec: dict, refs: list, style_text: str) -> dict:
    """Hero jobs for the slots a person asked for (``slide.slot``), each with its refusal reason when it cannot go. A hero uses the approved
    draft's exact prompt and references; only the model and the ratio change."""
    out = {}
    total, per = jobs.hero_counts(ctx.manifest, ctx.ledger)
    for ask in asked:
        sid, _, slot = ask.partition(".")
        key = next((k for k, r in plan["slots"].items() if r["slide"] == sid and r["slot"] == slot), None)
        row = {"ask": ask}
        out[ask] = row
        if key is None:
            row["reason"] = "that slot is not a generated picture slot of this deck"
            continue
        r = plan["slots"][key]
        if not hero_eligible(ctx.deck, sid, slot):
            row["reason"] = "only the cover, the idea and a full-bleed slide can have a final picture"
            continue
        drafts = [(k, j) for k, j in slot_jobs(ctx.manifest, key, "draft") if jobs.state(j, ctx.cache) == "saved"]
        if not drafts:
            row["reason"] = "there is no draft picture for this slot yet"
            continue
        k, j = sorted(drafts, key=lambda kj: kj[1].get("created_at") or "")[-1]
        d = dec.get(asset_id(j["sha256"]))
        g = j.get("guard") or {}
        if not (d and d["decision"] == "approve"):
            row["reason"] = "the draft is not approved by the deck's approver yet"
        elif not (g.get("checked") and not g.get("flagged")):
            row["reason"] = "the draft was not checked clean by the guard (a final picture needs a checked, clean draft)"
        elif total >= jobs.HERO_MAX_JOBS:
            row["reason"] = f"the deck already has {jobs.HERO_MAX_JOBS} final-picture jobs, failures included"
        elif per.get(key, 0) >= jobs.HERO_MAX_PER_SLOT:
            row["reason"] = "this slot already had a final picture and one retry"
        elif not j.get("prompt"):
            row["reason"] = "the draft's prompt is not on record"
        if row.get("reason"):
            continue
        ratio = runway.snap(r["aspect"], runway.TIER_MODEL["hero"], runway.TIER_SIZE["hero"])
        prompt = j["prompt"]
        attempt = per.get(key, 0) + 1
        row.update(slide=sid, slot=slot, key=key, tier="hero", model=runway.TIER_MODEL["hero"], ratio=ratio, prompt=prompt, draft_job=k,
                   job=runway.request_key(runway.TIER_MODEL["hero"], ratio, prompt, refs, f"{RAILS_VERSION}:{key}", attempt), attempt=attempt)
        total += 1
        per[key] = per.get(key, 0) + 1
    return out


# ---------------------------------------------------------------------------------------------------------- cards

def _card_id(parts) -> str:
    return "c_" + hashlib.sha256(json.dumps(parts, sort_keys=True, ensure_ascii=False).encode()).hexdigest()[:16]


def build_cards(ctx: Ctx, plan: dict, retry_unknown: bool = False, remake_style: bool = False) -> dict:
    """The cards a person reads: ``subjects`` (while stage g is not recorded for these words), ``pictures`` (drafts) and ``heroes``. Each has an
    id covering exactly its jobs, models, ratios, the cap and the spend so far. The app does no arithmetic: it shows these."""
    spent = jobs.spent_usd(ctx.manifest, ctx.ledger)
    sends = jobs.send_count(ctx.manifest, ctx.ledger)   # the per-send nonce: after any send every earlier card id is stale, even if the spend came out equal
    cap = ctx.cap
    cards = {}
    if not plan["stage_g"]["recorded"]:
        usd = jobs.SUBJECTS_ESTIMATE_USD
        cards["subjects"] = {"kind": "subjects", "usd": usd, "spent_usd": spent, "cap_usd": cap, "left_usd": round(cap - spent - usd, 2),
                             "over_cap": spent + usd > cap + 1e-9, "rows": [{"what": "stage g: 1 model call writes the picture subjects", "usd": usd}],
                             "id": _card_id(["subjects", plan["stage_g"]["request_sha"], cap, spent, sends]), "plan_file": "plan.json"}
        if getattr(ctx, "production_note", None):
            cards["subjects"]["production"] = ctx.production_note
        if getattr(ctx, "cap_raise_line", None):
            cards["subjects"]["cap_raised"] = ctx.cap_raise_line
        return cards
    new, held, optional, unknown, over = [], [], [], [], []
    running = spent
    for k, r in plan["slots"].items():
        if r["status"] == "held" or r["status"] == "rejected":
            held.append(f"{r['slide']}.{r['slot']}: {r.get('reason')}")
        elif r["status"] == "planned":
            j = ctx.manifest["jobs"].get(r["job"])
            st = jobs.state(j, ctx.cache) if j else "new"
            if st == "unknown":
                unknown.append(r["job"])
                if not retry_unknown:
                    continue
            elif st != "new":
                continue
            price = runway.credits_for(r["model"], runway.TIER_SIZE["draft"]) * jobs.USD_PER_CREDIT   # the row's own model: flash, or the gap fill's pro
            if running + price > cap + 1e-9:
                over.append(f"{r['slide']}.{r['slot']}")
                continue
            running += price
            new.append(r)
        elif r.get("optional"):
            optional.append(f"{r['slide']}.{r['slot']}: {r['optional']}")
    usd = round(sum(runway.credits_for(r["model"], "1K") * jobs.USD_PER_CREDIT for r in new), 2)
    rows = [{"model": m, "tier": "draft", "n": sum(1 for r in new if r["model"] == m), "credits_each": runway.credits_for(m, "1K"),
             "usd": round(sum(runway.credits_for(m, "1K") * jobs.USD_PER_CREDIT for r in new if r["model"] == m), 2)}
            for m in dict.fromkeys([runway.TIER_MODEL["draft"]] + [r["model"] for r in new])]   # one row per model (the gap fill may use pro)
    cards["pictures"] = {"kind": "drafts", "rows": rows,
                         "usd": usd, "spent_usd": spent, "cap_usd": cap, "left_usd": round(cap - spent - usd, 2), "held_back": held, "optional": optional,
                         "unknown": unknown, "over_cap": over, "territory_usd_info": ctx.territory_usd,
                         "prompts": {f"{r['slide']}.{r['slot']}": r["prompt"] for r in new}, "jobs": [r["job"] for r in new], "plan_file": "plan.json",
                         "preview": any(r.get("preview") for r in new),
                         "id": _card_id(["drafts", [(r["job"], r["model"], r["ratio"]) for r in new], cap, spent, sends, bool(retry_unknown)])}
    refused_subjects = [f"{r['slide']}.{r['slot']}: description refused ({r['subject_refused']}), {_refused_used(r)}" for r in plan["slots"].values() if r.get("subject_refused")]
    cards["pictures"]["refused_subjects"] = refused_subjects
    cards["pictures"]["remade"] = [f"{r['slide']}.{r['slot']}" for r in new if r.get("remake")]
    if getattr(ctx, "production_note", None):   # deck-prod-picker: what was pulled, for information (pulling costs nothing; not in the card id)
        cards["pictures"]["production"] = ctx.production_note
    heroes = [h for h in plan.get("heroes", {}).values() if h.get("job")]
    refused = [f"{h['ask']}: {h['reason']}" for h in plan.get("heroes", {}).values() if h.get("reason")]
    if heroes or refused:
        hu = round(sum(runway.credits_for(h["model"], "2K") * jobs.USD_PER_CREDIT for h in heroes), 2)
        cards["heroes"] = {"kind": "heroes", "rows": [{"model": runway.TIER_MODEL["hero"], "tier": "hero", "n": len(heroes), "credits_each": 20, "usd": hu}], "usd": hu,
                           "spent_usd": spent, "cap_usd": cap, "left_usd": round(cap - spent - hu, 2), "held_back": refused,
                           "over_cap": spent + hu > cap + 1e-9, "prompts": {h["ask"]: h["prompt"] for h in heroes}, "jobs": [h["job"] for h in heroes],
                           "id": _card_id(["heroes", [(h["job"], h["model"], h["ratio"]) for h in heroes], cap, spent, sends])}
    if getattr(ctx, "cap_raise_line", None):   # deck-picture-rule: the one raise, said on the card (the cap is already in every card id)
        for c in cards.values():
            c["cap_raised"] = ctx.cap_raise_line
    return cards


def _refused_used(r: dict) -> str:
    """What a slot whose scene the lint refused got instead, in the card's words (package 47: never 'generic used' when no generic scene was
    used): the scene rewritten without the refused words, a scene from the slide, a code template, or no picture and a designed panel."""
    if r.get("status") == "held":
        return "no picture: a designed panel takes its place"
    return {"stripped": "rewritten without the refused words", "slide": "a scene from the slide's own words used",
            "territory": "a subject from the territory used"}.get(r.get("subject_rescued") or r.get("subject_source"), "generic used")


def render_card(card: dict) -> str:
    """The card as the CLI prints it."""
    if card["kind"] == "subjects":
        return (f"SUBJECT CARD  card {card['id']}\n  stage g: 1 Claude call writes the picture subjects   ~${card['usd']:.2f}   (counts inside this deck's cap)\n"
                + (f"  {card['production']} (no cost)\n" if card.get("production") else "")
                + f"  preview prompts (code templates, NOT what will be sent): <cache>/plan.json\n"
                + (f"  {card['cap_raised']}\n" if card.get("cap_raised") else "")
                + f"  spent ${card['spent_usd']:.2f} | cap ${card['cap_usd']:.2f} | "
                f"left after this card ${card['left_usd']:.2f}     yes: --images subjects --yes-cost {card['id']}")
    word = {"drafts": "PICTURE COST CARD", "heroes": "FINAL PICTURE COST CARD"}[card["kind"]]
    lines = [f"{word}  card {card['id']}  (estimate; nothing is made until you say yes)"]
    for r in card["rows"]:
        lines.append(f"  {r['model']}  {r['tier']}  {r['n']} new x {r['credits_each']} credits = {r['n'] * r['credits_each']} credits  ${r['usd']:.2f}")
    if card.get("production"):
        lines.append(f"  {card['production']} (no cost)")
    for h in card.get("refused_subjects") or []:
        lines.append(f"  {h}")
    if card.get("remade"):
        lines.append(f"  Made again at a person's ask (--remake): {', '.join(card['remade'])}")
    for h in card.get("held_back") or []:
        lines.append(f"  Held back, no cost: {h}")
    for o in card.get("optional") or []:
        lines.append(f"  Optional, not included: {o}")
    if card.get("unknown"):
        lines.append(f"  Unknown, may already be charged: {len(card['unknown'])} (add --retry-unknown to put them on a card)")
    for o in card.get("over_cap") or []:
        lines.append(f"  Over the cap, not included: {o}")
    if card.get("territory_usd_info"):
        lines.append(f"  Territory frames already made for this pitch: ${card['territory_usd_info']:.2f} (for information; not counted in this deck's cap)")
    if card.get("preview"):
        lines.append("  Prompts below use code templates (stage g not recorded): preview, not final.")
    lines.append("  " + vpolicy.label())
    if card.get("cap_raised"):
        lines.append(f"  {card['cap_raised']}")
    lines.append(f"  This card ${card['usd']:.2f} | spent on this deck ${card['spent_usd']:.2f} | cap ${card['cap_usd']:.2f} | left after this card ${card['left_usd']:.2f}")
    lines.append(f"  Every prompt, in full: <cache>/plan.json.   yes: --images live --yes-cost {card['id']}")
    return "\n".join(lines)


# ---------------------------------------------------------------------------------------------------------- making

def guard_mode(environ=None) -> str:
    """NAPKIN_DECK_GUARD: ``auto`` (the default), ``local`` or ``claude``; anything else is refused rather than guessed."""
    env = os.environ if environ is None else environ
    m = str(env.get(ENV_GUARD) or "").strip().lower() or "auto"
    if m not in GUARD_MODES:
        raise GenError(f"{ENV_GUARD} must be one of {', '.join(GUARD_MODES)}, not {m!r}")
    return m


def _local_by() -> str:
    return f"ollama:{vguard.MODEL}"


def guard_fn(banned: list, safe: dict, post=None, claude=None, mode: str | None = None):
    """The guard on a saved picture: readable text, logos or brands and the banned imagery. It only adds flags, and it FAILS CLOSED.

    ``auto``: the local Ollama model first; when Ollama is not reachable (or does not answer), Claude Haiku looks instead (visuals.guard.
    ClaudeGuard, on Bedrock in the cloud). ``local`` / ``claude``: that checker only. When no checker could look (unreachable, an error,
    the call failed), the picture is FLAGGED with ``checked`` false and the reason: it is held for a person, never placed as if clean.
    ``post`` is the Ollama seam, ``claude`` the Claude one (a ``post(url, body)``; None: a ClaudeGuard)."""
    mode = mode or guard_mode()

    def check(data: bytes) -> dict:
        g, why = None, []
        if mode in ("auto", "local"):
            g = vguard.check_image(data, banned or None, **({"post": post} if post is not None else {}))
            g = {**g, "by": _local_by()} if g.get("checked") else g
            if not g.get("checked"):
                why.append(g.get("reason") or "the local check did not answer")
        if mode in ("auto", "claude") and not (g or {}).get("checked"):
            cg = None if (claude or GUARD_CLAUDE) else vguard.ClaudeGuard()
            cpost = claude or GUARD_CLAUDE or cg.post
            g = vguard.check_image(data, banned or None, post=cpost, name=vguard.CLAUDE_NAME)
            if g.get("checked"):
                g = {**g, "by": cg.by if cg else f"claude:{getattr(cpost, 'model', None) or vguard.CLAUDE_MODEL}"}
            else:
                why.append(g.get("reason") or f"{vguard.CLAUDE_NAME} did not answer")
        if g.get("checked"):
            _log_guard(mode, g, data)
            return g
        held = "not checked on a sensitive brief: needs a person" if safe.get("applies") else "not checked: held for a person"
        out = {**g, "checked": False, "flagged": True, "by": "not checked", "reason": f"{held} ({'; '.join(why)})"[:300]}
        _log_guard(mode, out, data, why)
        return out
    return check


def _log_guard(mode: str, g: dict, data: bytes, why=()) -> None:
    """The guard's verdict on one picture, one run-log line (``event=guard``): the checker, clean / flagged / not checked, and for a
    flag the kinds found (their counts, never the words a picture shows); for an unchecked one the checkers' errors."""
    verdict = "not_checked" if not g.get("checked") else "flagged" if g.get("flagged") else "clean"
    found = {k: len(v) for k, v in (g.get("found") or {}).items() if v}
    runlog.event("guard", mode=mode, by=g.get("by"), verdict=verdict, pic=hashlib.sha256(data or b"").hexdigest()[:12],
                 found=",".join(f"{k}:{n}" for k, n in found.items()) or None, why="; ".join(why)[:200] or None)


def run_subjects(ctx: Ctx, plan: dict, call=None, log=print) -> dict:
    """Stage g, on a yes to the subject card: one Claude call, recorded to ``<stages>/g_image_subjects.json`` and written to the ledger BEFORE it is made
    (so the cap counts it even if the process dies). ``call(request) -> (obj, usage)`` is injected in tests; live it is ``stages.image_subjects``."""
    from . import stages as stg
    call = call or stg.image_subjects
    cands = plan_candidates(ctx)   # the same slots make_plan asks about, so the recorded request matches
    banned = plan["banned_imagery"]
    req = subject_request(ctx.deck, ctx.inp, ctx.territories, askable(ctx.deck, cands), banned)
    prev = None
    if getattr(ctx, "fill", False):   # the gap fill asks only about the slots with no subject for their current row, in ONE call
        try:
            prev = json.loads((Path(ctx.stages) / STAGE_G_FILE).read_text())
        except (OSError, ValueError):
            prev = None
        have, subj = (prev or {}).get("rows_sha") or {}, (prev or {}).get("subjects") or {}
        whole = req
        req = {**req, "slots": [r for r in req["slots"] if not (r["key"] in subj and have.get(r["key"]) == row_sha(whole, r))]}
        if not req["slots"]:
            return prev
    key = "g_" + request_sha(req)
    with ctx.ledger.locked():
        spent = jobs.spent_usd(ctx.manifest, ctx.ledger)
        if spent + jobs.SUBJECTS_ESTIMATE_USD > ctx.cap + 1e-9:
            raise GenError(f"cap reached: ${spent:.2f} is spent of ${ctx.cap:.2f}; the subject call would pass it")
        ctx.ledger.append({"key": key, "tier": "subjects", "kind": "subjects", "estimate_usd": jobs.SUBJECTS_ESTIMATE_USD, "state": "creating"})
    obj, usage = call(req)
    if spec.PICTURE_PLAN:   # scene cards, assembled and linted in code; a refused card is re-asked ONCE with its reason, then has no picture
        subjects, usage = _scene_subjects(ctx, req, obj, usage, call, banned, key)
    else:
        subjects = {k: {"subject": str(v.get("subject") or ""), "kind": v.get("kind")} for k, v in (obj.get("subjects") or obj).items() if isinstance(v, dict)}
    usd = float((usage or {}).get("usd") or 0) or None
    rec = {"stage": "g", "produced_by": obj.get("produced_by") or "image_subjects", "request_sha": request_sha(req), "subjects": subjects, "usage": usage or {}}
    if getattr(ctx, "fill", False):   # merged with what was asked before, each subject kept with the row it was written for
        rec["subjects"] = {**((prev or {}).get("subjects") or {}), **subjects}
        rec["rows_sha"] = {**((prev or {}).get("rows_sha") or {}), **{r["key"]: row_sha(whole, r) for r in req["slots"]}}
    Path(ctx.stages).mkdir(parents=True, exist_ok=True)
    (Path(ctx.stages) / STAGE_G_FILE).write_text(json.dumps(rec, indent=1, ensure_ascii=False))
    with ctx.ledger.locked():
        ctx.ledger.append({"key": key, "tier": "subjects", "kind": "subjects", "usd": usd or jobs.SUBJECTS_ESTIMATE_USD, "state": "done"})
    ctx.manifest.setdefault("jobs", {})[key] = {"key": key, "kind": "subjects", "tier": "subjects", "usd": usd or jobs.SUBJECTS_ESTIMATE_USD, "state": "saved", "file": None}
    jobs.save_manifest(ctx.cache, ctx.manifest)
    log(f"stage g: {len(subjects)} subject(s) written")
    return rec


def _cards_to_subjects(obj: dict, scene: dict, banned=()) -> dict:
    """Stage g's scene cards as subjects (deck.scene.subject_of), each kept with its card fields for the fit check."""
    from . import scene as scn   # noqa: PLC0415
    out = {}
    for k, v in ((obj or {}).get("cards") or (obj or {}).get("subjects") or {}).items():
        if not isinstance(v, dict):
            continue
        v = {k: (lint.plain(x) if isinstance(x, str) else [lint.plain(y) for y in x] if isinstance(x, list) else x) for k, x in v.items()}   # ASCII forms
        subj = scn.subject_of(v, scene, banned=banned) if v.get("key_visual") else str(v.get("subject") or "")
        nots = [str(x) for x in (v.get("not") or scene.get("must_not") or [])]
        out[k] = {"subject": subj, "kind": v.get("kind"), "key_visual": str(v.get("key_visual") or ""), "setting": str(v.get("setting") or scene.get("setting") or ""),
                  "must_not": nots}
    return out


def _scene_subjects(ctx: Ctx, req: dict, obj: dict, usage: dict, call, banned: list, key: str) -> tuple:
    """The subjects from stage g's scene cards: linted with the scene lint; the refused ones re-asked once (``redo``: key -> reason), and
    any still refused recorded with an empty subject and the reason (no picture, never a template). ``(subjects, usage)``."""
    names = _names_deny(ctx)
    nums = sourced_numbers(ctx.deck, ctx.inp)
    scene = req.get("scene") or {}
    subjects = _cards_to_subjects(obj, scene, banned)
    bad = {k: (lint.lint_scene(v["subject"], banned, names, numbers=nums) if v["subject"] else "no scene card was written") for k, v in subjects.items()}
    bad.update({s["key"]: "no scene card was written" for s in req["slots"] if s["key"] not in subjects})
    bad = {k: w for k, w in bad.items() if w}
    if bad:
        with ctx.ledger.locked():
            ctx.ledger.append({"key": key + "_redo", "tier": "subjects", "kind": "subjects", "estimate_usd": jobs.SUBJECTS_ESTIMATE_USD, "state": "creating"})
        again, u2 = call({**req, "slots": [s for s in req["slots"] if s["key"] in bad], "redo": bad})
        with ctx.ledger.locked():
            ctx.ledger.append({"key": key + "_redo", "tier": "subjects", "kind": "subjects", "usd": float((u2 or {}).get("usd") or 0) or jobs.SUBJECTS_ESTIMATE_USD, "state": "done"})
        fixed = _cards_to_subjects(again, scene, banned)
        for k in list(bad):
            v = fixed.get(k)
            why = (lint.lint_scene(v["subject"], banned, names, numbers=nums) if v and v["subject"] else "no scene card was written")
            if not why:
                subjects[k] = v
                del bad[k]
        usage = {**(usage or {}), "redo": u2 or {}, "usd": float((usage or {}).get("usd") or 0) + float((u2 or {}).get("usd") or 0)}
    for k, why in bad.items():   # the refused text is kept for a person to read; it is never sent
        was = subjects.get(k) or {}
        subjects[k] = {"subject": "", "kind": was.get("kind"), "refused": why, "refused_subject": was.get("subject", ""),
                       # package 47: the refused card's own fields, kept here (never sent) so a scene rewritten in code keeps its fit-check card
                       **({"refused_card": {f: was[f] for f in ("key_visual", "setting", "must_not") if was.get(f)}} if was.get("key_visual") else {})}
    return subjects, usage


def retry_scene(r: dict, v: dict, check, names: dict | None = None) -> tuple:
    """The scene for a fit check's ONE second try (package 47): rewritten so the correction leads ('The last frame showed a kitchen; this
    must be inside a bright shop.') and the scene follows. The vision model's words on what it saw are model output, so the rewrite is linted
    like any scene: refused, the names and number words are taken out (scrub); still refused, the correction drops what was seen. Returns
    ``(scene, None)``, or ``(None, why)`` when no rewrite passes the lint (no second try is made, and the slot keeps that reason)."""
    from visuals import fit as vfit   # noqa: PLC0415
    card, base = r.get("card") or {}, " ".join(str(r.get("subject") or "").split())
    first = f"{vfit.correction(card, v)} {base}".strip()
    why = check(first)
    if not why:
        return first, None
    for t in (scrub(first, names), f"{vfit.correction(card, {**v, 'setting_seen': ''})} {base}".strip()):
        if t and not check(t):
            return t, None
    return None, f"the rewritten scene for a second try was refused ({why})"


def fit_failure(j: dict | None) -> str | None:
    """Why a made picture did not stay on its slot, in words, from the fit verdict kept on its job; None when it passed or was never looked at."""
    v = (j or {}).get("fit") or {}
    if not v or v.get("pass"):
        return None
    why = str(v.get("reason") or "it did not show the idea in its setting")
    if v.get("no_retry"):
        return f"the picture did not fit its scene ({why}); no second try: {v['no_retry']}"
    if int(v.get("try") or 1) >= 2:
        return f"the picture did not fit its scene on two tries ({why})"
    return f"the picture did not fit its scene ({why})"


def fit_pass(ctx: Ctx, plan: dict, keys: list, regenerate, check=None, log=print) -> dict:
    """The fit check on the pictures just made (``keys``: job keys): one look each against its scene card (visuals.fit.check: local Ollama,
    else Haiku; never Gemini). A fail gets ONE second try with a rewritten scene (retry_scene, linted like every scene), a new job that
    ``regenerate(todo)`` makes inside the deck's cap: a second try that would pass ``ctx.cap`` (its one recorded raise and the ceiling
    included) is not made. A second fail is dropped and the slot gets a designed panel (panel_reasons). The verdict is kept on the job
    (``fit``, with ``try`` and any ``no_retry``) and the reason on the row (``fit_failed``). Returns ``{passed, retried, dropped}``."""
    from visuals import fit as vfit   # noqa: PLC0415
    check = check or FIT_CHECK or vfit.check
    rows = {r.get("job"): r for r in plan["slots"].values() if r.get("job")}
    out = {"passed": [], "retried": [], "dropped": []}
    retry = []
    names = _names_deny(ctx) if hasattr(ctx, "names") else None
    nums = sourced_numbers(ctx.deck, ctx.inp) if hasattr(ctx, "inp") else set()
    lint_fn = lambda t: lint.lint_scene(t, plan["banned_imagery"], names, numbers=nums)  # noqa: E731
    cap = getattr(ctx, "cap", None)
    queued = 0.0
    card_of = lambda r: r.get("card") or {"key_visual": r.get("subject"), "setting": ""}  # noqa: E731
    for k in keys:
        j, r = ctx.manifest.get("jobs", {}).get(k), rows.get(k)
        if not j or not r or jobs.state(j, ctx.cache) != "saved":
            continue
        v = {**check((Path(ctx.cache) / j["file"]).read_bytes(), card_of(r)), "try": int(r.get("attempt") or 1)}
        j["fit"] = v
        if v.get("pass"):
            out["passed"].append(k)
            continue
        no = None
        if int(r.get("attempt") or 1) >= jobs.DRAFT_MAX_ATTEMPTS:
            no = "two pictures were already tried for this slot"
        scene_txt = None
        if not no:
            scene_txt, no = retry_scene(r, v, lint_fn, names)
        if not no and cap is not None:
            price = runway.credits_for(r["model"], runway.TIER_SIZE["draft"]) * jobs.USD_PER_CREDIT
            spent = jobs.spent_usd(ctx.manifest, getattr(ctx, "ledger", None)) + queued
            if spent + price > cap + 1e-9:
                no = f"it would pass this deck's picture limit (${spent:.2f} of ${cap:.2f} spent, the next picture costs ${price:.2f})"
            else:
                queued += price
        if no:
            v["no_retry"] = no
            r["fit_failed"] = fit_failure(j)
            out["dropped"].append(k)
            continue
        prompt = assemble_prompt(scene_txt, composition(ctx.deck["slides"][r["slide"]]["type"]), style_text_for(ctx.style, plan["banned_imagery"]),
                                 r.get("kind") or "photo")
        attempt = int(r.get("attempt") or 1) + 1
        nk = runway.request_key(r["model"], r["ratio"], prompt, [x.sha256 for x in vstyle.sendable(ctx.style)], f"{RAILS_VERSION}:{r['key']}", attempt)
        retry.append({"key": nk, "tier": "draft", "ratio": r["ratio"], "prompt": prompt, "slots": [r["key"]], "attempt": attempt,
                      "ref_shas": [x.sha256 for x in vstyle.sendable(ctx.style)], "card": "fit-retry"})
        r.update(card=card_of(r), job=nk, attempt=attempt, prompt=prompt, subject=scene_txt, fit_retry=v.get("reason"))   # the card the first look used
        out["retried"].append(k)
    if retry:
        regenerate(retry)
        for t in retry:
            j = ctx.manifest.get("jobs", {}).get(t["key"])
            r = rows.get(next((k for k in out["retried"] if rows[k].get("job") == t["key"]), None)) or {}
            if not j or jobs.state(j, ctx.cache) != "saved":
                r["fit_failed"] = f"the second try was not made or not saved ({(j or {}).get('error') or 'no picture came back'})"
                out["dropped"].append(t["key"])
                continue
            v = {**check((Path(ctx.cache) / j["file"]).read_bytes(), card_of(r)), "try": t["attempt"]}
            j["fit"] = v
            if v.get("pass"):
                out["passed"].append(t["key"])
            else:
                r["fit_failed"] = fit_failure(j)
                out["dropped"].append(t["key"])
    by_job = {r.get("job"): r for r in rows.values()}
    for k in out["dropped"]:
        why = (by_job.get(k) or rows.get(k) or {}).get("fit_failed") or fit_failure(ctx.manifest.get("jobs", {}).get(k)) or "it did not fit its scene"
        log(f"fit check: picture {k[:10]} dropped ({why}); a designed panel takes its place")
    jobs.save_manifest(ctx.cache, ctx.manifest)
    return out


def make(ctx: Ctx, plan: dict, card: dict, client, retry_unknown=False, guard_post=None, sleep=None, log=print) -> dict:
    """Make exactly the jobs on ``card`` (draft or hero). Returns what ``jobs.generate`` returns."""
    import time as _t
    todo = []
    rows = plan["slots"] if card["kind"] == "drafts" else {h["key"]: h for h in plan["heroes"].values() if h.get("job")}
    for r in rows.values():
        if r.get("job") not in card["jobs"]:
            continue
        todo.append({"key": r["job"], "tier": r["tier"], "ratio": r["ratio"], "prompt": r["prompt"], "slots": [r["key"] if "key" in r else r["slot"]],
                     "ref_shas": [x.sha256 for x in vstyle.sendable(ctx.style)] + ([sha for sha, _ in ctx.extra_refs] if r.get("fill") else []),
                     "attempt": r.get("attempt", 1), "card": card["id"], "model": r.get("model"), "fill": bool(r.get("fill"))})
    safe = {"applies": plan["safe_messaging"]["applies"]}
    extra = [{"uri": uri, "tag": f"frame{i}"} for i, (_, uri) in enumerate(getattr(ctx, "extra_refs", []), 1)]
    refs_for = lambda j: vstyle.reference_images(ctx.style) + (extra if j.get("fill") else [])  # noqa: E731
    res = jobs.generate(client, todo, ctx.cache, ctx.manifest, ctx.ledger, ctx.cap, refs_for, sleep=sleep or _t.sleep, retry_unknown=retry_unknown,
                        guard=guard_fn(plan["banned_imagery"], safe, guard_post), log=log)
    byjob = {r.get("job"): r for r in rows.values()}
    for j in todo:   # what each job was made with, for the record and for a later remake
        e = ctx.manifest["jobs"].get(j["key"])
        if e is not None:
            e.update(prompt=j["prompt"], style_hash=ctx.style.hash, card=card["id"], subject=byjob[j["key"]].get("subject"), subject_source=byjob[j["key"]].get("subject_source"),
                     subject_refused=byjob[j["key"]].get("subject_refused"), kind_hint=byjob[j["key"]].get("kind"))
    ctx.manifest.setdefault("cards", {})[card["id"]] = {"kind": card["kind"], "at": jobs.now(), "usd": card["usd"]}
    jobs.save_manifest(ctx.cache, ctx.manifest)
    if spec.PICTURE_PLAN and card["kind"] == "drafts" and getattr(ctx, "fill", False):   # the gap fill: stage g is its only model call, so no fit look
        for j in todo:
            e = ctx.manifest["jobs"].get(j["key"])
            if e is not None and jobs.state(e, ctx.cache) == "saved":
                e["fit"] = {"pass": True, "skipped": "gap fill: no vision check (stage g is the only model call)"}
        jobs.save_manifest(ctx.cache, ctx.manifest)
    elif spec.PICTURE_PLAN and card["kind"] == "drafts":   # the fit check, one retry, then drop
        regen = lambda todo2: jobs.generate(client, todo2, ctx.cache, ctx.manifest, ctx.ledger, ctx.cap, refs_for, sleep=sleep or _t.sleep,  # noqa: E731
                                            guard=guard_fn(plan["banned_imagery"], safe, guard_post), log=log)
        res = {**(res if isinstance(res, dict) else {}), "fit": fit_pass(ctx, plan, [j["key"] for j in todo], regen, log=log)}
    return res


# ---------------------------------------------------------------------------------------------------------- the record for slice 3

def _inspect(path: Path) -> dict:
    return images.inspect_file(path)


def write_generated(ctx: Ctx, plan: dict) -> dict | None:
    """``<stages>/generated.json`` and ``<stages>/assets/``: every picture the cache holds for a slot of this deck (the frames.json pattern).
    Slice 3's images pass reads it. A slot with a made picture is listed; a hero is listed as its slot's candidate."""
    pics = {}
    adir = Path(ctx.stages) / "assets"
    for key, r in plan["slots"].items():
        for tier, jk in (("draft", r.get("job")), ("hero", None)):
            cands = slot_jobs(ctx.manifest, key, tier)
            saved = sorted([(k, j) for k, j in cands if jobs.state(j, ctx.cache) == "saved"], key=lambda kj: kj[1].get("created_at") or "")
            if tier == "draft":
                dec = decisions(ctx.review, ctx.approver)
                saved = [(k, j) for k, j in saved if (dec.get(asset_id(j["sha256"])) or {}).get("decision") not in ("remove", "replace")]
                if r["status"] == "rejected":
                    saved = []
                # a remade picture (a replace) is the newest draft; the older one is dropped
            if spec.PICTURE_PLAN and tier == "draft":   # the picture plan: only a picture that passed the fit check is placed
                saved = [(k, j) for k, j in saved if (j.get("fit") or {}).get("pass")]
            for k, j in saved[-1:]:
                info = _inspect(Path(ctx.cache) / j["file"])
                adir.mkdir(parents=True, exist_ok=True)
                dst = adir / f"{info['sha256']}.{info['ext']}"
                shutil.copyfile(Path(ctx.cache) / j["file"], dst)
                g = j.get("guard") or {"checked": False, "flagged": False}
                pics[f"{key}#{tier}"] = {"anchor": r["anchor"], "slot": r["slot"], "key": key, "tier": tier, "model": j["model"], "prompt": j.get("prompt"),
                                         "subject": j.get("subject") or r.get("subject"), "subject_source": r.get("subject_source") or j.get("subject_source"),
                                         "subject_refusal": r.get("subject_refused") or j.get("subject_refused"), "file": f"assets/{info['sha256']}.{info['ext']}", "sha256": info["sha256"], "mime": info["mime"],
                                         "width": info["width"], "height": info["height"], "guard": g, "status": "flagged" if g.get("flagged") else "made", "job": k,
                                         "task": j.get("task"), "credits": j.get("cost_credits") or j.get("estimated_credits") or j.get("table_credits"),
                                         "at": j.get("created_at"), "style_hash": j.get("style_hash"), "kind": j.get("kind_hint") or r.get("kind") or "photo", "attempt": j.get("attempt", 1),
                                         "aspect": r["aspect"]}
    if not pics:
        p = Path(ctx.stages) / "generated.json"
        if p.exists():
            p.unlink()
        return None
    obj = {"stage": "generated", "produced_by": "deck.imagegen", "style": {"hash": ctx.style.hash}, "safe_messaging": plan["safe_messaging"],
           "words": plan["words_sha"], "pictures": pics}
    (Path(ctx.stages) / "generated.json").write_text(json.dumps(obj, indent=1, ensure_ascii=False))
    return obj


def write_plan(ctx: Ctx, plan: dict, cards: dict) -> Path:
    ctx.cache.mkdir(parents=True, exist_ok=True)
    p = ctx.cache / "plan.json"
    p.write_text(json.dumps({**plan, "cards": {k: {kk: vv for kk, vv in c.items() if kk != "prompts"} | {"prompts": c.get("prompts", {})} for k, c in cards.items()}},
                            indent=1, ensure_ascii=False))
    return p


def step(ctx: Ctx, mode: str, yes_cost: str | None = None, hero: list | None = None, retry_unknown=False, remake_style=False, client_factory=None,
         subjects_call=None, guard_post=None, sleep=None, out=print, remake=None) -> dict:
    """The whole image step for one build. ``mode``: ``subjects`` (the subject card, and stage g on a yes), ``plan`` (the picture card, no network),
    ``live`` (make exactly the jobs on the card the yes names). Writes plan.json and generated.json. Returns ``{plan, cards, made}``."""
    if mode not in MODES[1:]:
        raise GenError(f"--images {mode!r}: use subjects, plan or live")
    client_factory, subjects_call, guard_post, sleep = client_factory or CLIENT_FACTORY, subjects_call or SUBJECTS_CALL, guard_post or GUARD_POST, sleep or SLEEP
    plan = make_plan(ctx, mode, hero, remake_style, remake)
    cards = build_cards(ctx, plan, retry_unknown, remake_style)
    write_plan(ctx, plan, cards)
    made = None
    if mode == "auto":
        return auto_fill(ctx, plan, cards, hero, retry_unknown, remake_style, client_factory, subjects_call, guard_post, sleep, out)
    if "subjects" in cards:
        out(render_card(cards["subjects"]))
        if mode == "subjects" and yes_cost:
            if yes_cost != cards["subjects"]["id"]:
                raise GenError(f"--yes-cost {yes_cost} is not this card's id ({cards['subjects']['id']}): the plan changed or the id is wrong; nothing was made")
            run_subjects(ctx, plan, subjects_call, log=out)
            plan = make_plan(ctx, mode, hero, remake_style, remake)
            cards = build_cards(ctx, plan, retry_unknown, remake_style)
            write_plan(ctx, plan, cards)
        elif mode == "live":
            raise GenError("--images live is refused: stage g (the picture subjects) is not recorded for these words. Run --images subjects first and say yes to that card")
    for name in ("pictures", "heroes"):
        if name in cards:
            out(render_card(cards[name]))
    if mode == "live":
        want = [c for n, c in cards.items() if n in ("pictures", "heroes") and c["jobs"]]
        if yes_cost is None:
            if want:
                raise GenError("--images live needs --yes-cost <card id>: read the card above and say yes with its id; nothing was made")
        else:
            card = next((c for c in want if c["id"] == yes_cost), None)
            if card is None:
                ids = ", ".join(c["id"] for c in want) or "none: nothing is waiting"
                raise GenError(f"--yes-cost {yes_cost} matches no open card ({ids}): the plan changed or the id is wrong; nothing was made")
            if card["kind"] == "heroes" and card["over_cap"]:
                raise GenError("this card is over the cap: nothing was made")
            try:
                client = client_factory() if client_factory else runway.Client(runway.api_key())
            except runway.RunwayError as e:
                raise GenError(str(e)) from None
            made = make(ctx, plan, card, client, retry_unknown, guard_post, sleep, log=out)
            plan = make_plan(ctx, mode, hero, remake_style)   # no --remake now: the picture just made is current, never remade again by itself
            cards = build_cards(ctx, plan, retry_unknown, remake_style)
            write_plan(ctx, plan, cards)
    gen = write_generated(ctx, plan)
    return {"plan": plan, "cards": cards, "made": made, "generated": gen, "panels": panel_reasons(ctx, plan)}   # package 47: the slots a panel fills


def mark_planned(deck: dict, plan: dict) -> int:
    """Write each slot the plan will make as ``planned`` (from generated, with its subject and prompt), so the layout picker can count it as a picture
    source (``layouts.picture_source``). Returns how many."""
    n = 0
    for r in plan["slots"].values():
        im = ((deck["slides"][r["slide"]].get("slots") or {}).get(r["slot"]) or {}).get("image")
        if r["status"] != "planned" or not im or im.get("status") != "empty":
            continue
        im.update(status="planned", **{"from": {"kind": "generated"}}, subject=r["subject"], prompt=r["prompt"], kind=r["kind"])
        im.pop("reason", None)
        n += 1
    return n


def unplan(deck: dict, info: dict) -> None:
    """Slots still planned after the image step go back to empty, with the reason. No placeholder box is drawn for them."""
    ids = ", ".join(c["id"] for c in (info.get("cards") or {}).values()) or "a card"
    for sid, s in deck["slides"].items():
        for v in (s.get("slots") or {}).values():
            im = v.get("image") if isinstance(v, dict) else None
            if im and im.get("status") == "planned":
                for k in ("subject", "prompt", "from"):
                    im.pop(k, None)
                im["status"] = "empty"
                im["reason"] = f"planned, waiting for a person's yes on {ids}"[:300]


# ---------------------------------------------------------------------------------------------------------- package 47: the designed panel

#: Owner decision, 2026-12-06: a picture slot the plan could not fill (its scene refused and not rewritable, or a picture that did not fit its
#: scene after its one second try) gets a designed panel from the deck's look, never an empty hole. The words people read on the slot.
PANEL_WORDS = "Picture replaced by a designed panel: {why}"
PANEL_ALT = "A designed panel in the deck's own colours"
#: The panel's long side in pixels: large enough for a full-bleed slot at 16:9 without the low-resolution check firing.
PANEL_PX = 1920


def panel_reasons(ctx: Ctx, plan: dict) -> dict:
    """The slots of ``plan`` that end this build with no picture for a reason no card can change, ``{'<slide>.<slot>': why}``: a scene the
    lint refused that no rewrite passed, a slot whose two tries are used, or a made picture the fit check dropped. A slot waiting for a
    person's yes, a safe-messaging review or a Style Pack, or one a person removed, is not here: those are a person's to settle."""
    out = {}
    man = (getattr(ctx, "manifest", None) or {}).get("jobs") or {}
    for key, r in plan["slots"].items():
        st, reason, why = r.get("status"), str(r.get("reason") or ""), None
        if st == "held" and r.get("subject_refused"):
            why = f"the scene was refused ({r['subject_refused']}) and no rewrite of it passed"
        elif st == "held" and reason.startswith(("two pictures were already tried", "no safe subject")):
            tried = sorted([j for _, j in slot_jobs({"jobs": man}, key, "draft") if j.get("fit")], key=lambda j: j.get("created_at") or "")
            why = (fit_failure(tried[-1]) if tried else None) or reason
        elif st == "made" and spec.PICTURE_PLAN and not ((man.get(r.get("job")) or {}).get("fit") or {}).get("pass"):
            why = fit_failure(man.get(r.get("job"))) or "the picture was not checked against its scene"
        if why:
            out[f"{r['slide']}.{r['slot']}"] = why
    return out


#: A Runway failure that is the provider's content moderation ("Your request was blocked by this model provider's content moderation system").
MODERATED = re.compile(r"moderation|content polic|safety (?:system|filter)", re.I)


def slot_reasons(ctx: Ctx, plan: dict, stopped: str | None = None) -> dict:
    """Why each picture slot of ``plan`` shows no usable picture after this build, ``{'<slide>.<slot>': why}``, in three plain kinds:
    blocked by Runway's content moderation, held or refused by the check (the scene lint, or the picture guard), or not made (and why
    not). A made picture the guard cleared is not here; a draft waiting for approval is said elsewhere."""
    man = (getattr(ctx, "manifest", None) or {}).get("jobs") or {}
    cache = getattr(ctx, "cache", None)
    out = {}
    for key, r in plan["slots"].items():
        ref, st = f"{r['slide']}.{r['slot']}", r.get("status")
        if st == "made":
            g = (man.get(r.get("job")) or {}).get("guard") or {}
            if g.get("flagged"):
                out[ref] = (f"held by the picture check: {g.get('reason') or 'it found something to look at'}" if g.get("checked")
                            else f"held: the picture check could not look at it ({g.get('reason') or 'no answer'})")[:300]
            continue
        if st in ("held", "rejected"):
            if r.get("subject_refused"):
                out[ref] = f"refused by the check: its scene description broke a rule ({r['subject_refused']}), so no picture was made"[:300]
            else:
                out[ref] = f"not made: {r.get('reason') or 'held'}"[:300]
            continue
        tried = sorted((j for _, j in slot_jobs({"jobs": man}, key, "draft")), key=lambda j: j.get("created_at") or "")
        last = tried[-1] if tried else None
        state = jobs.state(last, cache) if last is not None and cache is not None else (last or {}).get("state")
        err = str((last or {}).get("error") or "")
        if state == "failed" and MODERATED.search(err):
            out[ref] = "blocked by Runway's content moderation: nothing was placed (Try again or Change asks for a new picture)"
        elif state == "failed":
            out[ref] = f"not made: Runway could not make it ({err[:120] or 'failed'})"
        elif state == "unknown":
            out[ref] = "not made: Runway did not answer the request (it may be charged; it is not sent again by itself)"
        else:
            out[ref] = f"not made: {stopped}" if stopped else "not made: no picture was asked for it in this build"
    return out


def panel_png(th, aspect: str, seed: str) -> tuple:
    """A designed panel as PNG bytes, ``(data, width, height)``: a block of the brand's accent with one large shape a shade darker on its right
    side (a disc, a half disc or three bands, chosen and placed by ``seed`` so two slots never share one picture) and a hairline in the paper
    colour. The left side stays one flat colour, so words may sit there. No words, no logo, nothing from the brief: colour and shape only."""
    from PIL import Image, ImageDraw   # noqa: PLC0415
    r = images.ratio(aspect)
    w, h = (PANEL_PX, max(1, round(PANEL_PX / r))) if r >= 1 else (max(1, round(PANEL_PX * r)), PANEL_PX)
    rgb = lambda hx: tuple(int(hx[i:i + 2], 16) for i in (0, 2, 4))  # noqa: E731
    ground, shape, line = rgb(th.accent), rgb(themes.blend(th.accent, th.ink, 0.28)), rgb(th.paper)
    n = int(hashlib.sha256(str(seed).encode()).hexdigest()[:8], 16)
    im = Image.new("RGB", (w, h), ground)
    d = ImageDraw.Draw(im)
    s = min(w, h)
    nudge = (n >> 4) % max(1, s // 12)
    kind = n % 3
    if kind == 0:   # a large disc on the right, partly off the edge
        rad = int(s * 0.62)
        cx, cy = int(w * 0.80) + nudge, int(h * 0.42)
        d.ellipse((cx - rad, cy - rad, cx + rad, cy + rad), fill=shape)
    elif kind == 1:   # a half disc rising from the foot, right of centre
        rad = int(s * 0.70)
        cx, cy = int(w * 0.74) + nudge, h
        d.pieslice((cx - rad, cy - rad, cx + rad, cy + rad), 180, 360, fill=shape)
    else:   # three upright bands on the right
        bw = max(1, int(w * 0.07))
        for i in range(3):
            x = int(w * 0.62) + nudge + i * int(bw * 1.6)
            d.rectangle((x, 0, x + bw, h), fill=shape)
    y = int(h * 0.86)
    d.rectangle((int(w * 0.06), y, int(w * 0.30), y + max(2, h // 240)), fill=line)
    buf = io.BytesIO()
    im.save(buf, "PNG", optimize=True)
    return buf.getvalue(), w, h


def place_panels(deck: dict, panels: dict, stages) -> list:
    """Put a designed panel (panel_png, from the deck's look) on each slot of ``panels`` (panel_reasons) still empty after every binding, its
    file in ``<stages>/assets`` like a generated picture, and say it on the slot (``reason``) and on the needs-you list in plain words
    (PANEL_WORDS). A slot a person removed, or one another source filled meanwhile, keeps what it has. Returns the slots filled."""
    from .pitch_ready import add_needs   # noqa: PLC0415
    if not panels:
        return []
    th = themes.get_theme(themes.DEFAULT, (deck.get("meta") or {}).get("brand") or {})
    done = []
    for ref, why in panels.items():
        sid, _, slot = ref.partition(".")
        s = deck["slides"].get(sid) or {}
        v = (s.get("slots") or {}).get(slot)
        im = v.get("image") if isinstance(v, dict) and v.get("kind") == "image" else None
        if not isinstance(im, dict) or im.get("status") != "empty" or im.get("removed") or im.get("asset") or im.get("aspect") not in spec.IMAGE_ASPECTS:
            continue
        data, w, h = panel_png(th, im["aspect"], f"{deck.get('meta', {}).get('deck_id', '')}:{ref}")
        sha = hashlib.sha256(data).hexdigest()
        dst = Path(stages) / "assets" / f"{sha}.png"
        dst.parent.mkdir(parents=True, exist_ok=True)
        if not dst.is_file():
            dst.write_bytes(data)
        aid = asset_id(sha)
        images.register_assets(deck, {aid: {"sha256": sha, "file": f"assets/{sha}.png", "mime": "image/png", "width": w, "height": h, "bytes": len(data),
                                            "rights": "own", "made": {"provider": "napkin", "model": "designed panel"}}})
        words = PANEL_WORDS.format(why=" ".join(str(why).split()))
        v["image"] = {"kind": "illustration", "status": "made", "aspect": im["aspect"], "basis": "creative", "asset": aid, "from": {"kind": "panel"},
                      "alt": PANEL_ALT, "reason": words[:images.REASON_MAX]}
        title = str(s.get("title") or "").strip()
        add_needs(deck, "check", (f"{title}: " if title else "") + words, sid, check="picture_panel")
        done.append(ref)
    return done


# ---------------------------------------------------------------------------------------------------------- deck-picture-controls

CAP_WORDS = "Not made: this deck's pictures have reached their cap (${spent:.2f} of ${cap:.2f}). Nothing more was spent."


def _client(client_factory):
    try:
        return client_factory() if client_factory else runway.Client(runway.api_key())
    except runway.RunwayError as e:
        raise GenError(str(e)) from None


def auto_fill(ctx: Ctx, plan: dict, cards: dict, hero, retry_unknown, remake_style, client_factory, subjects_call, guard_post, sleep, out) -> dict:
    """The gap fill (``--images auto``, the switch on): stage g for the short slots (one call, batched, inside the cap), then their pictures
    made at once, with no card click; stops at the cap with a plain word. Returns what ``step`` returns, plus ``stopped``."""
    stopped, made = None, None
    asked = askable(ctx.deck, plan_candidates(ctx))
    if "subjects" in cards:
        if not asked:
            cards.pop("subjects")
        elif cards["subjects"]["over_cap"]:
            stopped = CAP_WORDS.format(spent=cards["subjects"]["spent_usd"], cap=ctx.cap)
        else:
            run_subjects(ctx, plan, subjects_call, log=out)
            plan = make_plan(ctx, "auto", hero, remake_style)
            cards = build_cards(ctx, plan, retry_unknown, remake_style)
    pic = cards.get("pictures")
    said = {k: {f: r[f] for f in ("subject_refused", "subject_rescued", "subject_source") if r.get(f)} for k, r in plan["slots"].items() if r.get("subject_refused")}
    if pic and pic["jobs"]:
        out(f"gap fill: making {len(pic['jobs'])} picture(s) for the short slots (${pic['usd']:.2f}; ${pic['spent_usd']:.2f} spent of ${ctx.cap:.2f})")
        made = make(ctx, plan, pic, _client(client_factory), retry_unknown, guard_post, sleep, log=out)
        if made.get("stopped"):
            stopped = stopped or (CAP_WORDS.format(spent=jobs.spent_usd(ctx.manifest, ctx.ledger), cap=ctx.cap) if "cap" in made["stopped"] else made["stopped"])
        plan = make_plan(ctx, "auto", hero, remake_style)
        cards = build_cards(ctx, plan, retry_unknown, remake_style)
    for k, r in plan["slots"].items():   # a picture made from a rescued brief keeps the word on what was refused and what was used
        if k in said and not r.get("subject_refused"):
            r.update(said[k])
    if pic and pic.get("over_cap") and not stopped:
        stopped = CAP_WORDS.format(spent=jobs.spent_usd(ctx.manifest, ctx.ledger), cap=ctx.cap)
    cards = {k: c for k, c in cards.items() if k != "pictures" or c.get("jobs") or c.get("over_cap")}
    write_plan(ctx, plan, cards)
    gen = write_generated(ctx, plan)
    return {"plan": plan, "cards": cards, "made": made, "generated": gen, "stopped": stopped, "panels": panel_reasons(ctx, plan)}


def _data_uri(path: Path, max_px: int = 1536) -> str:
    """A picture as a JPEG data URI under Runway's 5MB, at most ``max_px`` on its long side (a reference frame or the picture to change)."""
    import base64
    from PIL import Image   # noqa: PLC0415
    with Image.open(path) as im:
        im = im.convert("RGB")
        if max(im.size) > max_px:
            im.thumbnail((max_px, max_px))
        buf = io.BytesIO()
        im.save(buf, "JPEG", quality=90)
    return "data:image/jpeg;base64," + base64.b64encode(buf.getvalue()).decode()


def production_refs(prod: dict | None, stages: Path, n: int = 3) -> list:
    """Up to ``n`` of the Production pictures the person sent, as Runway referenceImages for the gap fill: the key visual, then the storyboard's
    stills in shot order (placeable only), so the people, the place and the light match. ``[(sha256, data uri)]``."""
    if not prod:
        return []
    items = prod.get("items") or {}
    keys = list(dict.fromkeys(([images.production_master(prod)] if images.production_master(prod) else []) + images.hero_stills(prod)))
    out = []
    for k in keys:
        it = items.get(k) or {}
        f = Path(stages) / str(it.get("file") or "")
        if it.get("rights") == "reference_only" or not it.get("sha256") or not f.is_file():
            continue
        try:
            out.append((it["sha256"], _data_uri(f)))
        except (OSError, ValueError):
            continue
        if len(out) >= n:
            break
    return out


def run_picture_actions(ctx: Ctx, store, acts: list, deck: dict, lib: dict, client_factory=None, guard_post=None, sleep=None, out=print) -> list:
    """The paid Review actions (deck-picture-controls), each one a person's click: Try again (a new picture from the same brief, Production's
    generate op), Change this picture (Production's frame_edit: the current picture as @current, the reference frames, the words; Change
    parts or Redraw picture) and Make final (Production's upscale: the picture kept, twice the size). The switch does not matter (a click is
    consent); the cap does. Try again and Change come back as a proposal; Make final is applied. Returns the actions handled."""
    import time as _t
    paid = [a for a in acts if a["action"] in pc.PAID]
    if not paid:
        return []
    sleep = sleep or SLEEP or _t.sleep
    client_factory, guard_post = client_factory or CLIENT_FACTORY, guard_post or GUARD_POST
    safe = safe_state(ctx.inp, ctx.deck, ctx.review)
    banned = list(dict.fromkeys([*safe["banned"], *ctx.style.banned_imagery]))
    nums = sourced_numbers(ctx.deck, ctx.inp)
    client = None
    handled = []
    for a in paid:
        ref, key = a["ref"], a["slot_key"]
        try:
            if safe["applies"] and not safe["reviewed"]:
                raise pc.ControlError("This brief needs a person's review of its sensitive subject before any picture is made")
            job, version_kw = _action_job(ctx, store, a, deck, lib, banned, nums)
        except (pc.ControlError, GenError, runway.RunwayError) as e:
            store.messages[ref] = str(e)
            store.mark(a["id"])
            handled.append(a)
            continue
        cur = jobs.state(ctx.manifest["jobs"].get(job["key"]), ctx.cache)
        if cur != "saved":
            spent = jobs.spent_usd(ctx.manifest, ctx.ledger)
            if cur == "new" and spent + job["table_credits"] * jobs.USD_PER_CREDIT > ctx.cap + 1e-9:
                store.messages[ref] = CAP_WORDS.format(spent=spent, cap=ctx.cap)
                store.mark(a["id"])
                handled.append(a)
                continue
            try:
                client = client or _client(client_factory)
            except GenError as e:   # no Runway key on this engine: said on the slot, tried again on a later build
                store.messages[ref] = f"Runway is not reachable from this engine ({e}). Nothing was made or spent"
                handled.append(a)
                continue
            uris = job.pop("_uris")
            res = jobs.generate(client, [job], ctx.cache, ctx.manifest, ctx.ledger, ctx.cap, lambda j, u=uris: u, sleep=sleep,
                                guard=guard_fn(banned, {"applies": safe["applies"]}, guard_post), log=out)
            jobs.save_manifest(ctx.cache, ctx.manifest)
            if res.get("stopped") and "cap" in res["stopped"]:
                store.messages[ref] = CAP_WORDS.format(spent=jobs.spent_usd(ctx.manifest, ctx.ledger), cap=ctx.cap)
                store.mark(a["id"])
                handled.append(a)
                continue
        e = ctx.manifest["jobs"].get(job["key"]) or {}
        st = jobs.state(e, ctx.cache)
        if st != "saved":   # still running or unknown: the next build looks again (the job is request-keyed: never sent twice)
            store.messages[ref] = ("Runway is still making it: build again in a minute" if st in ("polling", "unknown")
                                   else f"Runway could not make it: {str(e.get('error') or 'failed')[:160]}. Nothing more is tried by itself")
            if st == "failed":
                store.mark(a["id"])
            handled.append(a)
            continue
        info = images.inspect_file(Path(ctx.cache) / e["file"])
        same = next((v for v in pc.live(store.get(key)) if v["sha256"] == info["sha256"]), None)
        if same is not None:   # Production's 'came back the same': nothing new to keep (the job and its cost stay in the history)
            store.messages[ref] = (f"It came back the same as v{same['version']}: nothing in it changed. Say it another way, or redraw the picture"
                                   if a["action"] != "final" else f"v{same['version']} is already the final picture")
            store.mark(a["id"])
            handled.append(a)
            continue
        g = e.get("guard") or {"checked": False, "flagged": False}
        rec = {"sha256": info["sha256"], "mime": info["mime"], "width": info["width"], "height": info["height"], "rights": "generated",
               "guard": {k: g[k] for k in ("checked", "flagged", "found", "reason") if k in g},
               "made": {"provider": "runway", "model": e.get("model"), "task": e.get("task"), "at": e.get("created_at"),
                        "credits": e.get("cost_credits") or e.get("estimated_credits") or e.get("table_credits")}}
        v = pc.add_version(store, key, Path(ctx.cache) / e["file"], rec, by=str(a["by"]), job_id=job["key"], model=e.get("model"),
                           credits=rec["made"]["credits"], **version_kw)
        store.messages[ref] = (f"v{v['version']} is ready: Apply, Keep both or Discard." if v.get("proposal")
                               else f"v{v['version']} is the final picture on the slide.")
        store.mark(a["id"])
        handled.append(a)
    store.save()
    return handled


def fresh_brief(ctx: Ctx, key: str, slide: dict, banned: list, nums: set, palette: str = "", kind=None) -> str | None:
    """The prompt a new picture for slot ``key`` gets now: stage g's recorded subject, rescued (rescue_subject: scrubbed, else the slide's
    own words, else the template) when the lint refuses it, with the composition and the style block. None with no stage g record."""
    try:
        rec = json.loads((Path(ctx.stages) / STAGE_G_FILE).read_text())
    except (OSError, ValueError):
        return None
    got = (rec.get("subjects") or {}).get(key) or {}
    if not got:
        return None
    banned = list(dict.fromkeys([*banned, *ctx.banned_extra]))
    names = _names_deny(ctx)
    check = (lambda t: lint.lint_scene(t, banned, names, numbers=nums)) if spec.PICTURE_PLAN else (lambda t: lint.lint_text(t, banned, numbers=nums))
    subject = str(got.get("subject") or "")[:SUBJECT_MAX]
    why = check(subject) if subject else (got.get("refused") or "no scene card was written")
    if why:
        subject, _ = rescue_subject(subject or got.get("refused_subject") or "", why, check, slide["type"], names, slide)
    if not subject:
        return None
    comp = composition(slide["type"]) + (f" {palette}" if palette else "")
    k = got.get("kind") if got.get("kind") in ("photo", "illustration") else (kind if kind in ("photo", "illustration") else "photo")
    try:
        return assemble_prompt(subject, comp, style_text_for(ctx.style, banned), k)
    except GenError:
        return None


def _action_job(ctx: Ctx, store, a: dict, deck: dict, lib: dict, banned: list, nums: set) -> tuple:
    """The one Runway job an action asks for, and how its result is kept: ``(job, version kwargs)``. Refused with ControlError in plain words."""
    ref, key, by = a["ref"], a["slot_key"], str(a["by"])
    sid, slot = a["slide"], a["slot"]
    cur = pc.save_original(store, key, deck, sid, slot, lib, by)
    if cur is None:
        raise pc.ControlError("There is no picture on this slot to work from: Replace puts one there")
    src = store.file(cur)
    s = deck["slides"][sid]
    aspect = pc._aspect(deck, sid, slot)
    brand_work = spec.picture_of(s)[0] in pc.BRAND_WORK_TYPES
    palette = ctx.palette if brand_work and ctx.palette and not lint.lint_text(ctx.palette, banned) else ""
    left = ctx.cap - jobs.spent_usd(ctx.manifest, ctx.ledger)
    act = a["action"]
    if act == "final":
        if cur["kind"] not in ("generated", "edited"):
            raise pc.ControlError("Make final works on a picture made here. A Production picture is made final in Production")
        model, scale = pc.OPS["upscale"]["model"], pc.OPS["upscale"]["scale"]
        credits = pc.upscale_credits(cur["width"], cur["height"], scale)
        k = runway.request_key(model, f"x{scale}", "upscale", [cur["sha256"]], f"{RAILS_VERSION}:{key}:final", 1)
        job = {"key": k, "tier": "final", "op": "upscale", "scale": scale, "model": model, "ratio": f"x{scale}", "prompt": "upscale", "slots": [key],
               "ref_shas": [cur["sha256"]], "attempt": 1, "card": a["id"], "table_credits": credits, "_uris": [{"uri": _data_uri(src, 4096)}]}
        return job, {"kind": "edited", "picked": True, "parent": cur["version"], "edits": [{"op": "upscale", "params": {"scale": scale}}],
                     "kind_hint": cur.get("kind_hint"), "alt": cur.get("alt"), "prompt": cur.get("prompt"), "from": {"kind": "generated"}}
    refs = ctx.extra_refs[:2] if act == "change" else ctx.extra_refs[:3]
    if act == "try_again":   # the slot's brief as it stands now (stage g's subject, rescued if the lint refuses it), else the picture's own
        prompt = (fresh_brief(ctx, key, s, banned, nums, palette, cur.get("kind_hint")) or cur.get("prompt")
                  or (((deck["slides"][sid].get("slots") or {}).get(slot) or {}).get("image") or {}).get("prompt"))
        if not prompt:
            raise pc.ControlError("Try again makes a new picture from this picture's brief, and this one has none. Use Change this picture to describe one")
        model = pc.fill_model(left)
        if model is None:
            raise pc.ControlError(CAP_WORDS.format(spent=ctx.cap - left, cap=ctx.cap))
        ratio = runway.snap(aspect, model, "1K")
        uris = vstyle.reference_images(ctx.style) + [{"uri": u, "tag": f"frame{i}"} for i, (_, u) in enumerate(refs, 1)]
        shas = [r.sha256 for r in vstyle.sendable(ctx.style)] + [sha for sha, _ in refs]
        k = runway.request_key(model, ratio, prompt, shas, f"{RAILS_VERSION}:{key}:try:{a['id']}", 1)   # a new picture per click, never per build
        job = {"key": k, "tier": "retry", "model": model, "ratio": ratio, "prompt": prompt, "slots": [key], "ref_shas": shas, "attempt": 1,
               "card": a["id"], "table_credits": pc.credits_for(model), "_uris": uris}
        return job, {"kind": "generated", "picked": False, "proposal_": True, "parent": cur["version"], "kind_hint": cur.get("kind_hint"),
                     "alt": cur.get("alt"), "prompt": prompt, "from": {"kind": "generated"}}
    # change: Production's frame_edit
    words = " ".join(str(a.get("words") or "").split())[:1000]
    if not words:
        raise pc.ControlError("Say what to change")
    why = lint.lint_text(words, banned, numbers=nums)
    if why:
        raise pc.ControlError(f"Those words cannot go to the picture model: {why}. Nothing was sent")
    mode = "redraw" if a.get("mode") == "redraw" else "parts"
    if mode == "redraw":
        prompt = (f"{words.rstrip('.')}. Keep the setting, light and style of @current. Full-bleed image; no text, captions, borders or panels. "
                  f"{palette} {vstyle.GUARD_RAILS} {DECK_RAILS}")
    else:   # the rails always: a live change painted a branded can from the reference frames (Lúnasa, 2026-12-01)
        prompt = f"{words.rstrip('.')}. Change only that in @current; everything else stays as it is. {palette} {vstyle.GUARD_RAILS} {DECK_RAILS}"
    prompt = " ".join(prompt.split())
    if len(prompt) > PROMPT_MAX:
        raise pc.ControlError("Those words are too long for the picture model: say it in fewer words")
    model = pc.OPS["frame_edit"]["model"]
    if pc.usd_for(model) > left + 1e-9:
        raise pc.ControlError(CAP_WORDS.format(spent=ctx.cap - left, cap=ctx.cap))
    ratio = runway.snap(aspect, model, "1K")
    uris = [{"uri": _data_uri(src), "tag": "current"}] + [{"uri": u, "tag": f"frame{i}"} for i, (_, u) in enumerate(refs, 1)]
    shas = [cur["sha256"]] + [sha for sha, _ in refs]
    k = runway.request_key(model, ratio, prompt, shas, f"{RAILS_VERSION}:{key}:change", 1)   # the same words on the same picture are one job
    job = {"key": k, "tier": "change", "model": model, "ratio": ratio, "prompt": prompt, "slots": [key], "ref_shas": shas, "attempt": 1,
           "card": a["id"], "table_credits": pc.credits_for(model), "_uris": uris}
    return job, {"kind": "edited", "picked": False, "proposal_": True, "parent": cur["version"], "kind_hint": cur.get("kind_hint"),
                 "alt": cur.get("alt"), "prompt": prompt, "edits": [{"op": "change", "params": {"words": words, "mode": mode}}], "from": {"kind": "generated"}}
