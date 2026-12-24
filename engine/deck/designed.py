"""deck-looks (design 'Deck tool: one flow per deck type, and decks that look designed', step 4, approved 10 Dec 2026).

The live builds of 10 Dec 2026 showed most text slides as a title and a few bullets over an empty lower half. Two layouts of the v3
library hold those slides instead, chosen by the slide's own content, drawn in native shapes in the PowerPoint and in CSS on the web:

* ``numbered_points``: two to eight points (a list, labelled pairs, cards, lines), each under a marker in the accent: an icon when the
  point's own words name one from the allow-listed keyword map (policy/icons.yaml), else its number. Columns for up to three, a 2 x 2 or
  3 x 2 grid for four to six, two columns of rows for seven or eight.
* ``statement_quote``: one statement set large beside an accent bar (a real quote gets its quotation mark), its support in a column
  beside it and the evidence lines as captions under it.

This module holds what both renderers read: the points and their markers, the statement and its support, and the rules the library's
``when.test`` calls. Nothing here rewords a slide: every word is a block's own, in its order. No model is called.
"""
from __future__ import annotations

import re

from . import spec

#: Block kinds a numbered point may come from (a small line is a caption, never a numbered point).
NUMBER_KINDS = ("bullets", "kv", "text", "statement", "callout", "card")
#: How many points the layout holds, and how many are set as columns or a grid (more are two columns of rows).
POINTS_MIN, POINTS_MAX, GRID_MAX = 2, 8, 6
#: The words of a point read for its icon: its heading, else its first words (the keyword map matches whole words only).
ICON_WORDS = 6
#: The kinds statement_quote takes beside its statement.
SUPPORT_KINDS = ("text", "small", "kv", "callout")
#: A statement the layout sets large is at most this many characters (a longer one is a paragraph: another layout holds it).
STATEMENT_MAX = 240


def _human(bl: list) -> bool:
    return any(b.get("human") or any(isinstance(i, dict) and i.get("human") for i in b.get("items") or []) for b in bl)


def _txt(b: dict) -> str:
    return str(b.get("text") or "").strip()


def points(bl: list) -> list | None:
    """The numbered points of ``bl``: ``[{heading, text}]`` in order (a bullet or kv row per item, a card with its title, a text,
    statement or callout line each), and the captions under them (small lines) as ``caption`` items with ``heading`` None. None when a
    block is of a kind a point cannot hold. Empty blocks are skipped."""
    out = []
    for b in bl:
        k = b["kind"]
        if k == "small":
            if _txt(b):
                out.append({"heading": None, "text": _txt(b)})
            continue
        if k not in NUMBER_KINDS:
            return None
        if k == "bullets":
            head = str(b.get("title") or "").strip()
            for n, i in enumerate(b.get("items") or []):
                t = str(i.get("text") if isinstance(i, dict) else i).strip()
                if t:
                    out.append({"heading": "", "text": t, "list_title": head if n == 0 else ""})
        elif k == "kv":
            out += [{"heading": str(i[0]).strip(), "text": str(i[1]).strip()} for i in b.get("items") or [] if str(i[1]).strip()]
        elif _txt(b):
            out.append({"heading": str(b.get("title") or "").strip() if k == "card" else "", "text": _txt(b)})
    return out


def split(bl: list) -> tuple | None:
    """``(points, captions, list_title)`` of a numbered slide, or None (see ``points``)."""
    got = points(bl)
    if got is None:
        return None
    pts = [p for p in got if p["heading"] is not None]
    caps = [p["text"] for p in got if p["heading"] is None]
    title = next((p.get("list_title") for p in pts if p.get("list_title")), "")
    return pts, caps, title


def points_2_8(s: dict, bl: list) -> bool:
    """numbered_points' rule: two to eight points from a list, labelled pairs or cards (at least one such block: lines alone are a
    statement), at most one caption line, no item a person must still supply (the placeholder layouts draw those)."""
    got = split(bl)
    if got is None or _human(bl):
        return False
    pts, caps, _ = got
    listy = any(b["kind"] in ("bullets", "kv", "card") for b in bl)
    return listy and POINTS_MIN <= len(pts) <= POINTS_MAX and len(caps) <= 1


def markers(pts: list, icons_on: bool, s: dict | None = None) -> list:
    """Per point, its marker: ``("icon", id)`` when icons are on and the point's heading (else its first ICON_WORDS words) names one icon
    of the allow-list that no earlier point of the slide took, else ``("number", "01")``. Never a brand, a claim or a guess: the keyword
    map's own rules (graphics.icon_for). A slide where any point names no icon is numbered throughout (owner, 10 Dec 2026: a mixed row reads as a
    mistake). ``s``: the slide, whose checked graphic choice (``slide['graphic']``, stage v) wins when it has one."""
    nums = [("number", f"{i + 1:02d}") for i in range(len(pts))]
    if not icons_on or not spec.GRAPHICS:
        return nums
    picked = picked_markers(s, pts)   # the graphic choice (stage v), checked; else the keyword rules below
    if picked is not None:
        return picked
    from . import graphics   # noqa: PLC0415
    out, seen = [], set()
    for i, p in enumerate(pts):
        words = p["heading"] or " ".join(p["text"].split()[:ICON_WORDS])
        iid = graphics.icon_for(words)
        if iid and iid not in seen:
            seen.add(iid)
            out.append(("icon", iid))
        else:
            out.append(nums[i])
    return out if all(m[0] == "icon" for m in out) else nums   # deck-looks round 2 (owner): a row is all icons or all numbers, never mixed


def statement(bl: list) -> tuple | None:
    """``(statement, italic, support, captions)`` of a statement slide, or None. The statement is the first statement or quote block, else
    a first line or a list of one; ``support`` are ``(label, text)`` pairs from the text, kv and callout blocks after it (a kv key is its
    label); ``captions`` the small lines."""
    if any(b["kind"] not in ("statement", "quote", "bullets") + SUPPORT_KINDS for b in bl):
        return None   # a from-to, a table, a chart, a picture...: another layout draws it (its emptiness never hides it)
    bl = [b for b in bl if _txt(b) or b.get("items")]
    if not bl:
        return None
    lead = next((b for b in bl if b["kind"] in ("statement", "quote")), None)
    if lead is None:
        b = bl[0]
        if b["kind"] in ("text", "callout"):
            lead = b
        elif b["kind"] == "bullets" and len([i for i in b.get("items") or [] if str(i.get("text") if isinstance(i, dict) else i).strip()]) == 1 \
                and not str(b.get("title") or "").strip():   # a titled list of one keeps its heading: a layout that draws it holds the slide
            lead = b
        else:
            return None
    if lead["kind"] == "bullets":
        i = next(i for i in lead["items"] if str(i.get("text") if isinstance(i, dict) else i).strip())
        line = str(i.get("text") if isinstance(i, dict) else i).strip()
    else:
        line = _txt(lead)
    support, caps = [], []
    for b in bl:
        if b is lead:
            continue
        k = b["kind"]
        if k not in SUPPORT_KINDS:
            return None
        if k == "small":
            caps.append(_txt(b))
        elif k == "kv":
            support += [(str(i[0]).strip(), str(i[1]).strip()) for i in b.get("items") or [] if str(i[1]).strip()]
        elif _txt(b):
            support.append(("", _txt(b)))
    return line, lead["kind"] == "quote", support, caps


def lead_figure(bl: list) -> tuple | None:
    """deck-looks round 4: ``(figure, rest, block)`` of a statement slide's first sourced evidence line that opens on a figure ('68% guessed
    less than half their real daily use.': '68%', 'guessed less than ...'), which the slide sets as a figure with its line and source
    beside the statement. The words are the line's own, split at its first space. None when no small line opens on one."""
    from .theme import is_figure   # noqa: PLC0415
    for b in bl:
        if b.get("kind") != "small" or not (b.get("evidence") or b.get("refs")) or b.get("internal"):
            continue
        t = _txt(b)
        head, _, rest = t.partition(" ")
        if rest.strip() and is_figure(head):
            return head, rest.strip(), b
    return None


def one_statement(s: dict, bl: list) -> bool:
    """statement_quote's rule: one statement (or a quote, or a single line or point) of at most STATEMENT_MAX characters, with at most three
    support items beside it and any number of caption lines, nothing a person must still supply."""
    got = statement(bl)
    if got is None or _human(bl):
        return False
    line, _it, support, _caps = got
    return len(line) <= STATEMENT_MAX and len(support) <= 3


# ---------------------------------------------------------------------------------------------------------- route cards
#: deck-looks round 2 (owner, 10 Dec 2026): the route choice (territory_choice) as cards side by side, the recommended one marked, not a table.
ROUTES_MIN, ROUTES_MAX = 2, 4
_RECOMMENDED = re.compile(r"\((?:[^)]*\b)?recommend(?:ed|ation)\b[^)]*\)", re.I)


def _bare(name: str) -> str:
    return re.sub(r"\s*\([^)]*\)\s*$", "", str(name)).strip().casefold()


def route_parts(name: str) -> tuple:
    """``(name, tag)``: a route's name and, when its words say so, the recommendation in its parenthesis ('recommended', 'our
    recommendation'), set as a tag over the name. Only the brackets go; the words are the route's own."""
    m = _RECOMMENDED.search(name)
    if not m:
        return name, ""
    return (name[:m.start()] + name[m.end():]).strip(), m.group(0)[1:-1].strip()


def routes(bl: list) -> tuple | None:
    """``(header, [(name, recommended, line, (kv block, row) or None)], lines)`` of a route choice: a one-column table whose rows after the header name
    two to four routes (a row naming '(recommended)' or '(our recommendation)' is the recommended one, its words kept), each route's line
    from a kv row keyed by its name (the parenthesis aside), and the slide's other lines (text, small, statement; a kv row no route takes)
    as ``(text, block)``. None when the slide is not one."""
    tables = [b for b in bl if b["kind"] == "table"]
    if len(tables) != 1 or any(b["kind"] not in ("table", "kv", "text", "small", "statement", "callout") for b in bl):
        return None
    rows = [list(r) for r in tables[0].get("rows") or []]
    if len(rows) < 1 + ROUTES_MIN or any(len(r) != 1 for r in rows) or len(rows) > 1 + ROUTES_MAX:
        return None
    header, names = str(rows[0][0]).strip(), [str(r[0]).strip() for r in rows[1:]]
    if not all(names):
        return None
    lines_by, taken = {}, set()
    for b in bl:
        if b["kind"] == "kv":
            for i, it in enumerate(b.get("items") or []):
                lines_by.setdefault(_bare(it[0]), (str(it[1]).strip(), (b, i)))
    out = []
    for n in names:
        got = lines_by.get(_bare(n))
        if got:
            taken.add((id(got[1][0]), got[1][1]))
        out.append((n, bool(_RECOMMENDED.search(n)), got[0] if got else "", got[1] if got else None))
    lines = []
    for b in bl:
        if b["kind"] == "kv":
            lines += [(f"{it[0]}: {it[1]}", b) for i, it in enumerate(b.get("items") or []) if (id(b), i) not in taken and str(it[1]).strip()]
        elif b["kind"] != "table" and _txt(b):
            lines.append((_txt(b), b))
    return header, out, lines


def approach_routes(bl: list) -> tuple | None:
    """The approach slide (credentials: 'How we would approach it', assemble.approach_slide) as route cards: one list of two to
    ROUTES_MAX routes, each 'Name: thought (lead line)' in the person's own words, split at its first colon into the card's name and its
    line; the slide's other lines (where the routes came from) under the cards. Same shape as ``routes``; None when it is not one."""
    lists = [b for b in bl if b["kind"] == "bullets"]
    if len(lists) != 1 or any(b["kind"] not in ("bullets", "text", "small") for b in bl):
        return None
    its = [(i, str(it.get("text") if isinstance(it, dict) else it).strip()) for i, it in enumerate(lists[0].get("items") or [])]
    its = [(i, t) for i, t in its if t]
    if not ROUTES_MIN <= len(its) <= ROUTES_MAX or any(isinstance(it, dict) and it.get("human") for it in lists[0].get("items") or []):
        return None
    rts = []
    for i, t in its:
        name, sep, rest = t.partition(": ")
        if not sep or not name.strip() or len(name) > 60:
            return None
        rts.append((name.strip(), False, rest.strip(), (lists[0], i)))
    lines = [(_txt(b), b) for b in bl if b["kind"] in ("text", "small") and _txt(b)]
    return str(lists[0].get("title") or "").strip(), rts, lines


def route_set(s: dict, bl: list) -> tuple | None:
    """The route cards a slide reads as: the route choice's table (``routes``) or the approach slide's list (``approach_routes``)."""
    if s.get("type") == "territory_choice":
        return routes(bl)
    if s.get("type") == "approach":
        return approach_routes(bl)
    return None


# ---------------------------------------------------------------------------------------------------------- the graphic choice (stage v)
#: deck-looks (owner, 10 Dec 2026): an optional cheap call where Claude (Haiku, stages.MODELS['v']) reads each presented slide's words and
#: returns a small spec per slide; code draws it. Claude never returns markup or words. A spec that fails ``check_pick`` is dropped for
#: that slide and the keyword rules stand (``markers``).
PICK_GRAPHICS = ("icons", "numbers", "statement", "figure", "none")
PICK_ANIMATIONS = ("build", "none")
PICK_FILE = "v_graphics.json"
#: The JSON the reply must match (checked by ``check_pick``; recorded beside the other stages).
PICK_SCHEMA = {
    "type": "object", "required": ["slides"],
    "properties": {"slides": {"type": "array", "items": {
        "type": "object", "required": ["id", "graphic"], "additionalProperties": False,
        "properties": {"id": {"type": "string"}, "graphic": {"enum": list(PICK_GRAPHICS)},
                       "icons": {"type": "array", "items": {"type": "string"}}, "animation": {"enum": list(PICK_ANIMATIONS)}}}}}}


def allowed_icons() -> list:
    """The icon ids Claude may name: the vendored allow-list less the brand and claim lists (graphics.ICON_DENY, ICON_CLAIMS)."""
    from . import graphics   # noqa: PLC0415
    return sorted(i for i in graphics.icons() if i not in graphics.ICON_DENY and i not in graphics.ICON_CLAIMS)


def pick_slides(deck: dict) -> list:
    """What the call reads: every presented content slide's id, type, title and points (the words as shown, one per marker its layout
    would draw: ``marker_items``), its planned layout, and what that layout can draw (``can``), never its notes."""
    from .validate import presented   # noqa: PLC0415
    out = []
    for sid in presented(deck):
        s = deck["slides"][sid]
        if s["type"] in ("title", "appendix", "appendix_sources", "requirement_trace"):
            continue
        bl = spec.shown_blocks(s, "client")
        got = marker_items(s, bl)
        if got:
            pts = got[1]
        else:
            got = split(bl) or ([], [], "")
            pts = [p["text"] for p in got[0]] or [str(b.get("text") or "") for b in bl if str(b.get("text") or "").strip()]
        lid = (s.get("layout") or {}).get("id") or ""
        out.append({"id": sid, "type": s["type"], "title": s["title"], "layout": lid, "has": HAS.get(lid, ""),
                    "points": pts[:POINTS_MAX], "can": graphics_for(s, deck)})
    return out


#: What a slide's planned layout already draws as its visual (the call reads it to keep restraint: a slide with one needs no marker,
#: and the deck's share of slides with a visual counts these too).
HAS = {**dict.fromkeys(("objective_panel", "big_number", "kpi_row"), "figure"), **dict.fromkeys(("chart", "chart_full"), "chart"),
       **dict.fromkeys(("process_chevrons", "timeline_strip", "journey_row", "matrix_2x2", "timeline_rows"), "diagram"),
       **dict.fromkeys(("shift_line", "comparison"), "contrast"),
       **dict.fromkeys(("execution", "execution_visual", "execution_stack", "picture_column", "image_text", "image_left", "image_grid",
                        "full_bleed_statement", "frames_strip"), "picture or mock-up"),
       **dict.fromkeys(("statement_quote", "emphasis_bar", "reframe", "big_statement", "quote_full"), "statement set large")}


#: deck-carry fix 7: the layouts that draw a point's marker. On any other layout a pick of icons or numbers draws nothing, so the call
#: is offered only what the slide's layout can draw. deck-graphics (owner, 10 Dec 2026 evening: 'decks have almost no graphics'): the
#: panel, step, row and card layouts draw one too, each only what it draws: an accent disc with a number or an icon beside each item
#: (numbered points, a close's next steps, the route cards), or an icon above or before each item where the layout already holds one
#: (statement and grid points, process chevrons, journey stages, table rows, a territory's labelled rows). The key is ``marker_items``'
#: first value (route cards are drawn by native_table and cards).
MARKERS = {"numbered_points": ("icons", "numbers"), "close": ("icons", "numbers"), "routes": ("icons", "numbers"),
           "statement_points": ("icons",), "grid_points": ("icons",), "process_chevrons": ("icons",), "journey_row": ("icons",),
           "rows_aside": ("icons",), "kv_rows": ("icons",)}
MARKER_LAYOUTS = ("numbered_points",)   # (kept: the layout every marker kind began on)
#: A group of markers holds two to this many items (one marker beside one item is decoration, not a pattern).
MARKERS_MAX = {"close": 5, "routes": ROUTES_MAX, "kv_rows": 5}


def _close_rows(bl: list) -> list | None:
    """The next-step rows a close draws beside its ask (render_pptx._lay_close_v3): a list's items, labelled pairs, cards; None when a
    block is of a kind the close does not hold."""
    rows = []
    for b in bl:
        k = b["kind"]
        if k in ("statement", "text", "small"):
            continue
        if k == "bullets":
            rows += [str(i.get("text") if isinstance(i, dict) else i).strip() for i in b.get("items") or []
                     if str(i.get("text") if isinstance(i, dict) else i).strip()]
        elif k == "kv":
            rows += [f"{a}: {v}" for a, v in b.get("items") or []]
        elif k == "card":
            if _txt(b):
                rows.append(_txt(b))
        else:
            return None
    return rows


def marker_items(s: dict, bl: list | None = None, lid: str | None = None) -> tuple | None:
    """``(kind, [item words])``: the items a slide's layout puts a marker on, one per marker, in drawing order (the words as shown), or
    None when its layout draws no marker group here. ``kind`` keys MARKERS. Each list is the one the renderer marks, so a pick's icons
    line up with the items they sit beside."""
    from . import graphics, layouts   # noqa: PLC0415
    lid = lid or (s.get("layout") or {}).get("id")
    bl = spec.shown_blocks(s, "client") if bl is None else bl
    if not lid or _human(bl):
        return None
    words = None
    kind = lid
    if lid == "numbered_points":
        got = split(bl)
        if got and points_2_8(s, bl):
            words = [": ".join(x for x in (p["heading"], p["text"]) if x) for p in got[0]]
    elif lid in ("statement_points", "grid_points"):
        pts = layouts.statement_points(bl)
        if pts and (2 <= len(pts) <= 3 if lid == "statement_points" else 3 <= len(pts) <= 6 and all(p["heading"] for p in pts)):
            words = [": ".join(x for x in (p["heading"], p["text"]) if x) for p in pts]
    elif lid in ("process_chevrons", "journey_row"):
        items = graphics.steps_of(bl)
        lo, hi = (graphics.PROCESS_MIN, graphics.PROCESS_MAX) if lid == "process_chevrons" else (graphics.JOURNEY_MIN, graphics.JOURNEY_MAX)
        if items and lo <= len(items) <= hi:
            words = [" ".join(c for c in it if c) for it in items]
    elif lid == "rows_aside":
        tables = [b for b in bl if b["kind"] == "table"]
        if len(tables) == 1 and layouts.rows_aside(s, bl):
            body = [[str(c).strip() for c in r] for r in (tables[0].get("rows") or [])[1:]]
            if len(body) > 1 and graphics.row_headings(s, body):
                words = [" ".join(r) for r in body]
    elif lid == "close":
        words = _close_rows(bl)
    elif lid in ("native_table", "cards"):
        got = route_set(s, bl)
        if got and spec.GRAPHICS:
            kind, words = "routes", [": ".join(x for x in (route_parts(r[0])[0], r[2]) if x) for r in got[1]]
    elif lid in ("territory", "territory_wide"):
        kvs = [b for b in bl if b["kind"] == "kv"]
        if len(kvs) == 1:
            kind, words = "kv_rows", [f"{a}: {v}" for a, v in kvs[0].get("items") or [] if str(v).strip()]
            if len(words) != len(kvs[0].get("items") or []):
                words = None
    if not words or not 2 <= len(words) <= MARKERS_MAX.get(kind, POINTS_MAX):
        return None
    return kind, words


def graphics_for(s: dict, deck: dict | None = None) -> list:
    """The graphics a slide's planned layout can draw (stage v is offered only these): icons and/or numbers on a layout that draws a
    marker per item (``MARKERS``, ``marker_items``), icons only where the deck draws icons (a deck type's recipe may turn them off:
    graphics.icons_on), else none. 'statement' and 'figure' are drawn by the slide's own layout from its words, never by the pick, so they
    are not offered. A slide with no planned layout (the render picks it) is offered every graphic, as before."""
    lid = (s.get("layout") or {}).get("id")
    if not lid:
        return list(PICK_GRAPHICS)
    got = marker_items(s, None, lid)
    if not got:
        return ["none"]
    icons_ok = True
    if deck is not None and spec.GRAPHICS:
        from . import graphics   # noqa: PLC0415
        icons_ok = graphics.icons_on(deck)
    kinds = [k for k in MARKERS[got[0]] if k != "icons" or icons_ok]
    return kinds + ["none"]


ENTRY_SCHEMA = PICK_SCHEMA["properties"]["slides"]["items"]


def _entry(e):
    """One reply entry made checkable: an ``icons`` that is not a list (Haiku wrote '' for 'no icons', UAT 10 Dec 2026: the whole reply
    of two decks was dropped for it) is read as none. Anything else stands as written for the schema to judge."""
    if isinstance(e, dict) and "icons" in e and not isinstance(e["icons"], list) and not str(e["icons"] or "").strip():
        e = {k: v for k, v in e.items() if k != "icons"}
    return e


def check_pick(obj, deck: dict) -> dict:
    """``{slide id: {graphic, icons, animation}}`` for every entry of the reply that passes: the schema (entry by entry: one bad entry
    drops only itself), a presented slide's id, icons only from ``allowed_icons`` (none twice; '' for a point without one), as many icons
    as the slide has points, a graphic its layout can draw. Then ``restrain``: never the same marker treatment on two slides in a row.
    Anything else is dropped."""
    import jsonschema   # noqa: PLC0415
    if not isinstance(obj, dict) or not isinstance(obj.get("slides"), list):
        return {}
    ok_ids = set(allowed_icons())
    seen_slides = {x["id"]: x for x in pick_slides(deck)}
    out = {}
    for e in obj["slides"]:
        e = _entry(e)
        try:
            jsonschema.validate(e, ENTRY_SCHEMA)
        except jsonschema.ValidationError:
            continue
        sl = seen_slides.get(e["id"])
        if sl is None or e["id"] in out:
            continue
        icons = [str(i).strip() for i in e.get("icons") or []]
        if e["graphic"] not in (sl.get("can") or PICK_GRAPHICS):   # a graphic the slide's layout cannot draw: none (its animation stands)
            out[e["id"]] = {"graphic": "none", "icons": [], "animation": e.get("animation") or "build"}
            continue
        if e["graphic"] == "icons":
            named = [i for i in icons if i]
            if len(icons) != len(sl["points"]) or any(i not in ok_ids for i in named) or len(set(named)) != len(named) or not named:
                continue
        out[e["id"]] = {"graphic": e["graphic"], "icons": icons if e["graphic"] == "icons" else [], "animation": e.get("animation") or "build"}
    return restrain(out, deck, seen_slides)


def restrain(picks: dict, deck: dict, seen: dict | None = None) -> dict:
    """deck-graphics restraint (owner, 10 Dec 2026): never two identical graphic treatments in a row. A slide whose marker treatment (its
    layout's marker kind and the graphic: icons or numbers) is the one the slide before it carries takes 'none' (its animation stands); a
    numbered list keeps its numbers (they are its layout, not an added graphic)."""
    from .validate import presented   # noqa: PLC0415
    seen = seen if seen is not None else {x["id"]: x for x in pick_slides(deck)}
    prev = None
    for sid in presented(deck):
        g = picks.get(sid)
        if g is None:
            prev = None
            continue
        got = marker_items(deck["slides"][sid]) if g["graphic"] in ("icons", "numbers") else None
        key = (got[0], g["graphic"]) if got else None
        if key and key == prev and got[0] != "numbered_points":
            picks[sid] = {"graphic": "none", "icons": [], "animation": g.get("animation") or "build"}
            key = None
        prev = key
    return picks


def apply_pick(deck: dict, picks: dict) -> int:
    """Write each checked spec onto its slide (``slide['graphic']``); returns how many slides took one. The words are untouched."""
    n = 0
    for sid, g in (picks or {}).items():
        s = deck["slides"].get(sid)
        if s is not None:
            s["graphic"] = dict(g)
            n += 1
    return n


def picked_markers(s: dict | None, pts: list) -> list | None:
    """The markers a slide's checked spec gives (``slide['graphic']``), or None to fall back to the keyword rules: icons where the spec named
    one (still from the allow-list), the point's number where it gave ''; numbers throughout for 'numbers'."""
    g = (s or {}).get("graphic") or {}
    if g.get("graphic") == "numbers":
        return [("number", f"{i + 1:02d}") for i in range(len(pts))]
    if g.get("graphic") == "icons" and len(g.get("icons") or []) == len(pts):
        ok = set(allowed_icons())
        if all(i in ok for i in g["icons"]):
            return [("icon", i) for i in g["icons"]]
        return [("number", f"{n + 1:02d}") for n in range(len(pts))]   # one point without an icon: the row is numbered (never mixed)
    return None


def picked_icons(s: dict | None, n: int, blank_first: bool = False) -> list | None:
    """The icons a slide's checked spec names for a group of ``n`` items on an icon-only marker layout (``MARKERS``): every item an
    allow-listed icon, none twice; else None (the layout's keyword rules then stand, as before). ``blank_first``: the first item stands
    apart from the row (statement_points' anchor, in the title's column), so it may go without one ('') while the row has them."""
    g = (s or {}).get("graphic") or {}
    ids = list(g.get("icons") or [])
    if g.get("graphic") != "icons" or len(ids) != n:
        return None
    row = ids[1:] if blank_first and ids and not ids[0] else ids
    if len(row) < 2 or not all(row) or len(set(row)) != len(row):
        return None
    ok = set(allowed_icons())
    return ids if all(i in ok for i in row) else None


def picked_marks(s: dict | None, n: int, icons_on: bool) -> list | None:
    """The markers a slide's checked spec draws on a layout that adds them only when picked (a close's next steps, the route cards, a
    territory's rows): ``[(kind, value)]`` for 'icons' (when the deck draws icons; a point without one numbers the row) or 'numbers';
    None for 'none' or no spec (the layout is drawn clean, as before)."""
    g = (s or {}).get("graphic") or {}
    if g.get("graphic") not in ("icons", "numbers"):
        return None
    if g["graphic"] == "icons" and not icons_on:
        return None
    return picked_markers(s, [None] * n)
