"""Render deck.json to one self-contained, animated web deck (deck.html). Deterministic, no model.

The web twin of render_pptx: same slide order, layouts per slide type, theme, footer, DRAFT and
failed-check flags, and the evidence notes. One file with inline CSS and JS and no network
requests, so it can be emailed, attached or hosted as is.

Motion: each block reveals in reading order when its slide enters (rise and fade, list items and
table rows staggered, bars grow with counting values, the from/to arrow draws). Press B for build
mode, where each block waits for a click like a PowerPoint build. Delays are fixed in the markup
(``--d``), so the same deck.json always gives the same choreography.

Keys: arrows / space / page keys to move (a pitch's story ends at its last presented slide; A opens
the appendix and returns), B build mode, O overview, N notes, P presenter view
(opens an audience window kept in sync), F fullscreen. Printing gives one slide per page.

``slide_views`` is shared with render_hyperframes, which drives the same markup with GSAP.
"""
from __future__ import annotations

import base64
import html
import json
import re
from pathlib import Path

from . import export_clean, images, less_text, numfmt, pitch_ready, spec
from . import theme as themes
from .refs import fmt
from .layouts import picture_sides as _pic_sides
from .render_pptx import DARK_TYPES, THEME, _kicker, band_label, dark_types
from .spec import blocks_sha, frame_for, shown_blocks

#: The accent is 2.2:1 on white, so accent-coloured text on light slides uses a darker amber
#: (--accent-ink, 5.9:1 on white, 5.2:1 on the tint); dark slides keep the accent (7.3:1 on ink).
KICKERS = {"title": None, "real_question": "The real question", "idea": "The idea"}   # title: _kicker(meta)
HEAD_FONT = "Cambria, Charter, 'Iowan Old Style', Georgia, serif"
BODY_FONT = "Calibri, Carlito, 'Segoe UI', 'Helvetica Neue', Arial, sans-serif"


_STRIKE = re.compile(r"~~(.+?)~~", re.S)


def _a(t) -> str:
    """Escape text for an HTML attribute or the page title: money as people write it, a ``~~struck~~`` word plain (no markup in an attribute).
    A person's own words (numfmt.is_verbatim) are escaped only."""
    if numfmt.is_verbatim(t):
        return html.escape(t, quote=True)
    return _STRIKE.sub(r"\1", html.escape(numfmt.format_text(str(t)), quote=True))


def _e(t) -> str:
    """Escape text for HTML. A ``~~word~~`` the copy wrote is a real strike-through (``<s>``), never the tildes. A person's own words
    (numfmt.is_verbatim) are escaped only: tildes, figures and all, as they typed them."""
    if numfmt.is_verbatim(t):
        return html.escape(t, quote=True)
    return _STRIKE.sub(r"<s>\1</s>", html.escape(numfmt.format_text(str(t)), quote=True)).replace("~~", "")   # money as people write it, at render time only


def _pa(part) -> str:
    """Package 64: the ``data-part`` attribute of a part the person can pick on the slide ('' for none): ``s04.title``, ``s04.b2`` (block 2 of
    the slide's blocks in deck.json), ``s04.b2.i3`` (item 3 of that block, a table's row 3), ``s04.picture`` (a picture's slot). The ids come
    from deck.json's slide ids and block and item positions, never from the markup, so a rebuild keeps them."""
    return f' data-part="{_a(part)}"' if part else ""


def _bp(b) -> str | None:
    """The part id of a shown block (``_tagged``), or None (a line the renderer adds, such as the illustrative quote's label)."""
    return b.get("_part") if isinstance(b, dict) else None


def _ip(b, n: int) -> str | None:
    """The part id of the ``n``-th item (or row) a shown block still shows, or None."""
    ps = b.get("_iparts") if isinstance(b, dict) else None
    return ps[n] if ps and 0 <= n < len(ps) else None


def _text_part(bl: list, text: str, label: str = "") -> str | None:
    """The part id of the shown block (or its item) whose words are ``text``, for a layout that lays out the words, not the blocks (the
    designed statement_quote): a block's own text, a list item, or a kv row ``label: text``. None when no block says it."""
    t = str(text or "").strip()
    for x in bl:
        if not isinstance(x, dict) or not x.get("_part"):
            continue
        if str(x.get("text") or "").strip() == t:
            return x["_part"]
        for n, i in enumerate(x.get("items") or []):
            if x.get("kind") == "kv" and isinstance(i, (list, tuple)) and len(i) > 1:
                hit = str(i[1]).strip() == t and str(i[0]).strip() == str(label or "").strip()
            else:
                hit = str(i.get("text") if isinstance(i, dict) else i).strip() == t
            if hit:
                return _ip(x, n) or x["_part"]
    return None


def _tagged(sid: str, s: dict, audience: str) -> list:
    """``spec.shown_blocks`` with each block's part id (``_part``) and its shown items' ids (``_iparts``): the positions in deck.json, so an
    item the plan moved to the notes leaves a gap rather than renumbering the rest. The slide in deck.json is not changed."""
    moved = spec.moved_map(s, audience)
    out = spec._shown({**s, "blocks": [{**b, "_part": f"{sid}.b{bi}"} for bi, b in enumerate(s["blocks"])]}, audience, moved)
    for b in out:
        if not b.get("_part"):
            continue
        bi = int(b["_part"].rsplit(".b", 1)[1])
        src = s["blocks"][bi]
        seq = src.get("items") if isinstance(src.get("items"), list) else src.get("rows") if isinstance(src.get("rows"), list) else None
        if seq is not None:
            gone = moved.get(bi) or set() if isinstance(src.get("items"), list) else set()
            b["_iparts"] = [f"{b['_part']}.i{k}" for k in range(len(seq)) if k not in gone]
    return out


def chart_rows(series: list, inp) -> list:
    """(label, display value, bar width 0-100, number, suffix) per bar, values from fact refs."""
    rows = []
    for s in series:
        row = inp.doc_facts.get(s["ref"]) or inp.facts.get(s["ref"]) or {}
        v = row.get("value")
        if not isinstance(v, (int, float)) or isinstance(v, bool):
            rows.append((s["label"], "n/a", 0, None, ""))
            continue
        pct = row.get("unit") == "proportion"
        rows.append((s["label"], fmt(row), v * 100 if pct else v, round(v * 100 if pct else v, 1), "%" if pct else ""))
    top = max([r[2] for r in rows] + [0])
    if any(r[4] != "%" for r in rows) and top:   # not all shares: scale to the largest bar
        rows = [(a, b, w * 100 / top, n, sfx) for a, b, w, n, sfx in rows]
    return rows


#: The poster mock-up's text box (px): 440 wide less its 14 px border and 40 px padding a side, 660 high less border, padding and room for
#: the answer line. Its lines take the largest of POSTER_PX that fits, at about 0.56 em a character, 1.05 em a line.
POSTER_BOX = (332, 400)
POSTER_PX = (64, 56, 48, 42, 36, 32, 28, 24)


def poster_px(lines) -> int:
    """The font size (px) the poster's copy lines fit at, every word kept: the largest of POSTER_PX whose wrapped height fits POSTER_BOX."""
    import math
    w, h = POSTER_BOX
    for px in POSTER_PX:
        per = max(1, int(w / (0.56 * px)))
        rows = sum(max(1, math.ceil(sum(len(x) + 1 for x in str(ln).split()) / per)) for ln in lines if str(ln).strip())
        longest = max((len(x) for ln in lines for x in str(ln).split()), default=0)
        if rows * px * 1.05 <= h and longest * 0.56 * px <= w:
            return px
    return POSTER_PX[-1]


#: Package 49 (owner: 'make sure the pictures don't have overflowing text'): the phone mock-up's screen text box (px on the 1920 stage):
#: 400 wide less its 16 px bezel and 38 px padding a side, 720 high less the bezel and 60 px padding top and bottom (the notch sits inside
#: the top padding, so a fitted first line is never under it). Lines take the largest of PHONE_PX that fits, 22 px apart, the answer line
#: (22 px, 1.35) with its 40 px above it counted; FRAME_FLOOR_PX (12 pt) is the floor. Below the floor the copy is set as plain copy in
#: the column, never clipped and never run out of the phone (validate: mock_text_overflow says so).
PHONE_BOX = (292, 568)
PHONE_PX = (34, 32, 30, 28, 26, 24)
FRAME_FLOOR_PX = 24


def _rows(lines, w: float, px: float, em: float = 0.56) -> tuple:
    """``(wrapped rows, longest word fits)`` for ``lines`` at ``px`` in a box ``w`` px wide (about ``em`` em a character)."""
    import math
    per = max(1, int(w / (em * px)))
    rows = sum(max(1, math.ceil(sum(len(x) + 1 for x in str(ln).split()) / per)) for ln in lines if str(ln).strip())
    longest = max((len(x) for ln in lines for x in str(ln).split()), default=0)
    return rows, longest * em * px <= w


def phone_px(lines, answer: str = "") -> int | None:
    """The font size (px) the phone's copy lines fit its screen at, every word kept, or None when even FRAME_FLOOR_PX does not fit."""
    w, h = PHONE_BOX
    n = len([ln for ln in lines if str(ln).strip()])
    ans_rows = _rows([answer], w, 22)[0] if str(answer or "").strip() else 0
    room = h - ((40 + 22 + ans_rows * 22 * 1.35) if ans_rows else 0)
    for px in PHONE_PX:
        rows, ok = _rows(lines, w, px)
        if ok and rows * px * 1.25 + max(0, n - 1) * 22 <= room:
            return px
    return None


def poster_fits(lines) -> bool:
    """True when the poster's lines fit POSTER_BOX at its floor size (poster_px's last size): else the web sets them as plain copy."""
    w, h = POSTER_BOX
    rows, ok = _rows(lines, w, POSTER_PX[-1])
    return ok and rows * POSTER_PX[-1] * 1.05 <= h


def mock_overflow(s: dict) -> str | None:
    """Package 49: why an execution's copy cannot sit inside its web mock-up (phone or poster) at the floor size, or None when it can (or
    the slide draws no such mock-up). The web then sets it as plain copy; validate reports it as mock_text_overflow."""
    if s.get("type") != "execution" or s.get("ooh") or s.get("strip") or (s.get("layout") or {}).get("id") not in (None, "flow", "execution", "execution_stack"):
        return None   # a picture layout sets the copy as its lead, beside the picture: no mock-up frame to run out of
    cp = next((b for b in s.get("blocks") or [] if b.get("kind") == "copy"), None)
    if not cp:
        return None
    fr = frame_for(s.get("title") or "")
    if fr == "phone" and phone_px(cp.get("lines") or [], cp.get("answer") or "") is None:
        return f"the copy does not fit inside the phone at {FRAME_FLOOR_PX} px (12 pt), so the web deck sets it as plain copy beside the title"
    if fr == "poster" and not poster_fits(cp.get("lines") or []):
        return f"the copy does not fit inside the poster at {POSTER_PX[-1]} px (12 pt), so the web deck sets it as plain copy beside the title"
    return None


class _Slide:
    """Builds one slide's markup, handing out reveal delays (ms) and build steps (one per block)."""

    def __init__(self, inp, sid: str | None = None):
        self.inp, self.t, self.f = inp, 0, 0
        self.sid = sid       # package 64: the slide's id, for the title's data-part
        self.last = {0: 0}   # build step -> latest reveal delay in it (ms)
        self.icons = None    # deck-graphics: the ids of the icons the pptx drew on this slide, in item order (None: none)
        self.kv_icons = False  # deck-graphics: the icons stand before a territory's labelled rows (stage v's pick)

    def icon(self, i: int, n: int, size_in: float) -> str:
        """The inline SVG of item ``i`` of ``n`` when the pptx drew an icon group of exactly ``n`` here, else ''."""
        if not self.icons or len(self.icons) != n:
            return ""
        from . import graphics   # noqa: PLC0415
        return graphics.icon_svg(self.icons[i], size_in)

    def tp(self) -> str | None:
        """The title's part id (``s04.title``), or None on a probe."""
        return f"{self.sid}.title" if self.sid else None

    def rv(self, cls, inner, tag="div", gap=140, attrs="", part=None):
        """One revealing element: delay from the running clock, build step from the current block (``part``: its data-part, package 64)."""
        attrs += _pa(part)
        d = self.t
        self.t += gap
        self.last[self.f] = max(self.last.get(self.f, 0), d)
        return f'<{tag} class="rv {cls}" style="--d:{d}ms" data-d="{d}" data-f="{self.f}"{attrs}>{inner}</{tag}>'

    def words(self, text, cls, tag="p", gap=38, part=None):
        """Text revealed word by word (big statements and dark-slide titles)."""
        out = []
        for w in str(text).split():
            out.append(f'<span class="w" style="--d:{self.t}ms" data-d="{self.t}">{_e(w)}</span>')
            self.last[self.f] = max(self.last.get(self.f, 0), self.t)
            self.t += gap
        self.t += 120
        return f'<{tag} class="ws {cls}" data-f="{self.f}"{_pa(part)}>{" ".join(out)}</{tag}>'

    def blocks(self, blocks):
        """Markup for a list of blocks, each its own build step."""
        return "".join(self.block(b) for b in blocks)

    def block(self, b):
        """One block by kind (mirrors render_pptx._flow)."""
        k, t = b["kind"], str(b.get("text", "")).strip()
        if k in ("text", "small", "statement", "quote", "callout") and not t:
            return ""
        self.f += 1
        hum = (" human" if b.get("human") else "") + (" internal" if b.get("internal") else "")
        p = _bp(b)
        if k == "statement":
            return self.words(t, "b-statement" + hum, part=p)
        if k == "quote":
            return self.rv("b-quote" + hum, _e(t), "blockquote", 200, part=p)
        if k in ("text", "small", "callout"):
            return self.rv(f"b-{k}{hum}", _e(t), "div" if k == "callout" else "p", part=p)
        if k == "card":
            return self.rv("b-card" + hum, f'<div class="cap">{_e(b.get("title", ""))}</div><p>{_e(t)}</p>', part=p)
        if k == "bullets":
            head = self.rv("b-cap", _e(b["title"]), "p", 100) if b.get("title") else ""
            items = "".join(
                self.rv("human" if isinstance(i, dict) and i.get("human") else "", _e(i["text"] if isinstance(i, dict) else i), "li", 90, part=_ip(b, n))
                for n, i in enumerate(b["items"]))
            return f'<div class="b-bullets{hum}"{_pa(p)}>{head}<ul>{items}</ul></div>'
        if k == "table":
            rows = b["rows"]
            head = self.rv("", "".join(f"<th>{_e(c)}</th>" for c in rows[0]), "tr", 80, part=_ip(b, 0))
            body = "".join(self.rv("", "".join(f"<td>{self._row_icon(n, len(rows) - 1) if j == 0 else ''}{_e(c)}</td>" for j, c in enumerate(r)), "tr", 55, part=_ip(b, n + 1))
                           for n, r in enumerate(rows[1:]))
            return f'<table class="b-table{" small" if b.get("small") else ""}{hum}"{_pa(p)}><thead>{head}</thead><tbody>{body}</tbody></table>'
        if k == "kv":
            ki = self.kv_icons and self.icons and len(self.icons) == len(b["items"])
            return f'<dl class="b-kv"{_pa(p)}>' + "".join(
                self.rv("", f"<dt>{self.icon(n, len(b['items']), 0.36) if ki else ''}{_e(key)}</dt><dd>{_e(val)}</dd>", gap=120, part=_ip(b, n))
                for n, (key, val) in enumerate(b["items"])) + "</dl>"
        if k == "fromto":
            a = self.rv("ft from", f'<div class="cap">From</div><p>{_e(b["from"])}</p>', gap=260)
            arrow = self.rv("ft-arrow", '<svg viewBox="0 0 80 40" aria-hidden="true"><path d="M4 20H70M54 6l16 14-16 14"/></svg>', gap=260)
            z = self.rv("ft to", f'<div class="cap">To</div><p>{_e(b["to"])}</p>')
            return f'<div class="b-fromto{hum}"{_pa(p)}>{a}{arrow}{z}</div>'
        if k == "steps":
            cells = "".join(
                self.rv("step", f'<div class="no">{i + 1:02d}</div><div class="lab">{_e(lab)}</div><p>{_e(" ".join(map(str, val)))}</p>', gap=120, part=_ip(b, i))
                for i, (lab, *val) in enumerate(b["items"]))
            return f'<div class="b-steps" style="--n:{len(b["items"])}"{_pa(p)}>{cells}</div>'
        if k == "chart":
            ch = b["chart"]
            cap = self.rv("b-cap", _e(ch["title"]), "p", 100) if ch.get("title") else ""
            rows = {r[0]: r for r in chart_rows(ch["series"], self.inp)}
            hero = "".join(
                self.rv("hero", f'<b class="big val"{"" if rows[h][3] is None else f" data-v={rows[h][3]:g} data-sfx={rows[h][4]!r}"}>{_e(rows[h][1])}</b>'
                                f'<span>{_e(h)}</span>', gap=420)
                for h in ch.get("hero") or [] if h in rows)
            cap = (f'<div class="b-hero">{hero}</div>' if hero else "") + cap
            bars = "".join(
                self.rv("bar", f'<span class="lab">{_e(lab)}</span><span class="track"><i style="width:{w:.1f}%"></i></span>'
                               f'<b class="val"{"" if n is None else f" data-v={n:g} data-sfx={sfx!r}"}>{_e(shown)}</b>', gap=110)
                for lab, shown, w, n, sfx in chart_rows(ch["series"], self.inp))
            return f'<div class="b-chart"{_pa(p)}>{cap}{bars}</div>'
        if k == "stats":
            cells = "".join(self.rv("stat", f'<b class="big">{_e(x.get("value", ""))}</b><span>{_e(x.get("label", ""))}</span>', gap=220, part=_ip(b, n))
                            for n, x in enumerate(b["items"]))
            return f'<div class="b-stats" style="--n:{max(1, len(b["items"]))}"{_pa(p)}>{cells}</div>'
        if k == "sketch":
            lines = "".join(f"<p>{_e(x)}</p>" for x in t.split("  ->  "))
            return self.rv("frame sketch", f'{lines}<div class="note">Illustrative, not final</div>', gap=200, part=p)
        if k == "copy":
            return self.mock(b)
        return self.rv("b-text" + hum, _e(t), "p", part=p) if t else ""


    def _row_icon(self, i: int, n: int) -> str:
        if not self.icons:
            return ""
        from . import graphics   # noqa: PLC0415
        return self.icon(i, n, graphics.ICON_ROW_IN)

    def mock(self, b):
        """The copy in the frame of its channel (b["frame"]: phone, search, audio, poster)."""
        fr, lines, ans = b.get("frame"), b["lines"], b["answer"]
        pa = _pa(_bp(b))   # package 64: the copy block is one part
        note = '<div class="mock-note">Illustrative, not final</div>'
        px = phone_px(lines, ans) if fr == "phone" else None
        if fr == "phone" and px is not None:   # package 49: at the largest size that fits the screen, else plain copy below (never spilled)
            body = "".join(self.rv("", _e(x), "p", 220).replace('style="--d:', f'style="font-size:{px}px;--d:', 1) for x in lines) + self.rv("answer", _e(ans), "p")
            return f'<div class="mock-wrap"{pa}><div class="phone"><div class="notch"></div><div class="screen">{body}</div></div>{note}</div>'
        if fr == "search":
            q = next((x.split(":", 1)[1].strip(" '\"") for x in lines if x.lower().startswith("query:")), "")
            ad = [x for x in lines if not x.lower().startswith("query:")]
            heads = [x.split(":", 1)[1].strip() for x in ad if x.lower().startswith("headline:")]
            rest = [x.split(":", 1)[1].strip() if x.lower().split(":")[0] in ("ad", "description") else x for x in ad if not x.lower().startswith("headline:")]
            ad = ([" | ".join(heads)] if heads else []) + rest
            bar = self.rv("q", '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10" cy="10" r="6.5"/><path d="M15 15l6 6"/></svg>' + _e(q), gap=260)
            card = self.rv("ad", '<span class="sp">Sponsored</span>' + "".join(f'<p class="{"h" if i == 0 and heads else "d"}">{_e(x)}</p>' for i, x in enumerate(ad))
                           + f'<p class="lp">{_e(ans)}</p>', gap=200)
            return f'<div class="mock-wrap"{pa}><div class="serp">{bar}{card}</div>{note}</div>'
        if fr == "audio":
            secs = next((int(w) for w in str(ans).split() if w.isdigit()), None)
            bars = "".join(f'<i style="height:{h}%"></i>' for h in "30 73 73 41 32 46 58 30 76 87 50 46 45 34 30 65 84 53 56 73 49 30 43 65 49 58 88 67 32 42 35 40 52 85 73 34 66 54 31 38 66 66 35 79".split())
            head = self.rv("wave", bars, gap=200) + self.rv("time", f"<span>0:00</span><span>{f'0:{secs:02d}' if secs else ''}</span>", gap=160)
            body = "".join(self.rv("", _e(x), "p", 200) for x in lines)
            return f'<div class="mock-wrap"{pa}><div class="audio">{head}<div class="script">{body}</div>{self.rv("answer", _e(ans), "p")}</div>{note}</div>'
        if fr == "poster" and poster_fits(lines):   # the lines set at the largest size that fits the poster (UAT round 4: 64 px ran out of the frame)
            px = poster_px(lines)
            body = "".join(self.rv("line", _e(x), "p", 260).replace('style="--d:', f'style="font-size:{px}px;--d:', 1) for x in lines) + self.rv("answer", _e(ans), "p")
            return f'<div class="mock-wrap"{pa}><div class="poster">{body}</div>{note}</div>'
        body = "".join(self.rv("", _e(x), "p", 160) for x in lines)
        return f'<div class="frame copy"{pa}>{body}{self.rv("answer", _e(ans), "p")}</div>'


def _mockup(im: dict | None = None, label: str = "") -> str:
    """The labels under a frame, a strip or a mock-up scene: the picture's own (unless approved; never on a designed panel), then the fixed
    'Mock-up'. Owner, 2026-12-10: every picture drawn anywhere carries the deck's label until a person approves it, a mock-up's too (the
    picture plan once left a frame with 'Mock-up' alone), as the pptx's _pills draws it."""
    own = ""
    if im is not None and im.get("status") != "approved" and not images.is_panel(im):
        flagged = (im.get("status") == "flagged" and not spec.PICTURE_PLAN) or images.to_check(im)   # the picture plan: never the red mark (a picture to check is marked)
        own = f'<span class="mockup own{" flagged" if flagged else ""}">{_e(images.picture_label(im, label) + images.flag_suffix(im))}</span>'
    return own + f'<span class="mockup">{_e(spec.MOCKUP_LABEL)}</span>'


def _framed_markup(s: dict, got: list, deck: dict, fig, label: str) -> tuple | None:
    """deck-graphics on the web: the storyboard strip (3 or 4 shots, numbered, 'Mock-up') or the picture in its drawn frame (CSS boxes
    around the picture at the window's exact aspect, the labels under the frame). None: no frame for this picture (drawn as before)."""
    from . import graphics   # noqa: PLC0415
    if not graphics.part_on(deck, "mockups"):
        return None
    fm = (s.get("ooh") or {}).get("formats") or []
    cells = [(f, im) for f in fm for slot, im in got if slot == f.get("slot")]
    if cells and spec.GRAPHICS:   # out of home: every format Production made, each in its own frame at its own aspect, named under it
        frs = [graphics.frame_of(deck, spec.picture_of(s)[1], im) for _, im in cells]
        if all(frs):
            hpx = min(330.0, 1500.0 / sum(fr["ratio"] for fr in frs))
            html_cells = ""
            for (f, im), fr in zip(cells, frs):
                figure = fig(f["slot"], im, f"width:100%;aspect-ratio:{fr['ratio']:.4f}").replace('class="pic', 'class="pic framed', 1)
                html_cells += (f'<div class="ooh-cell" style="width:{fr["ratio"] * hpx:.0f}px"><div class="frame-wrap f-{fr["kind"]}">{figure}<i class="f-stand"></i></div>'
                               f'<p class="ooh-name">{_e(f.get("name") or "")}</p></div>')
            return (f'<div class="pics ooh-row">{html_cells}</div><div class="pics sb-pills f-pills">{_mockup(cells[0][1], label)}</div>', "pic-ooh")
    shots = [(slot, im) for slot, im in got if slot.startswith("shot_")]
    if len(shots) >= spec.STRIP_MIN:   # a strip across the foot of the slide: each frame at its own aspect, numbered, with its caption
        st = s.get("strip") or {}
        nums = st.get("shots") if len(st.get("shots") or []) == len(shots) else list(range(1, len(shots) + 1))
        caps = st.get("captions") if len(st.get("captions") or []) == len(shots) else [""] * len(shots)
        assets = deck.get("assets") or {}

        def ratio(im):   # each frame keeps its own aspect, as the pptx draws it
            a = assets.get(im.get("asset")) or {}
            return f'{a["width"] / a["height"]:.4f}' if a.get("width") and a.get("height") else im["aspect"].replace(":", "/")
        cells = "".join(f'<div class="sb-cell">{fig(slot, im, "width:100%;aspect-ratio:" + ratio(im))}<div class="sb-n"><b>{n}</b><i></i></div>'
                        f'<p class="sb-cap">{_e(c)}</p></div>' for n, c, (slot, im) in zip(nums, caps, shots))
        note = f'<span class="sb-note">{_e(st["note"])}</span>' if st.get("note") else ""
        rows = spec.strip_rows(len(shots))
        if len(rows) > 1:   # five or six frames: two rows of at most four, every frame drawn (round 3: six were cut to four)
            return (f'<div class="pics strip sb-strip sb2" style="--per:{rows[0]}">{cells}</div>'
                    f'<div class="pics sb-pills f-pills">{_mockup(shots[0][1], label)}{note}</div>', "pic-sb pic-sb2")
        return (f'<div class="pics strip sb-strip" style="grid-template-columns:repeat({len(shots)},1fr)">{cells}</div>'
                f'<div class="pics sb-pills f-pills">{_mockup(shots[0][1], label)}{note}</div>', "pic-sb")
    pic = next(((slot, im) for slot, im in got if slot == "picture"), None)
    fr = graphics.frame_of(deck, spec.picture_of(s)[1], pic[1]) if pic else None
    if not fr:
        return None
    slot, im = pic
    r = fr["ratio"]
    w = 360 if r < 0.8 else 460   # the frame's bezel and labels take the class's extra 100 px (PIC_CSS pw460 / pw560)
    style = f"width:{w}px;aspect-ratio:{r:.4f}"
    figure = fig(slot, im, style).replace('class="pic', 'class="pic framed', 1)
    return (f'<div class="pics side"><div class="frame-wrap f-{fr["kind"]}">{figure}'
            f'<i class="f-stand"></i><div class="f-pills">{_mockup(im, label)}</div></div></div>', f"pic-side pw{w + 100}")


def _mock_markup(sid: str, s: dict, b: "_Slide", deck: dict, blocks: list, drawn: dict, pictures: dict, src, box=None,
                 from_pptx: bool = False, assets_dir=None, label: str = "Illustrative") -> tuple | None:
    """spec.MOCKUPS on the web: ``(body, scene, class)`` for an execution drawn as a mock-up (mockup.applies), or None. The left column holds
    the role, the copy the ad does not carry and the answer; the scene is mockup.scene at the pptx's own box, as one inline SVG placed
    absolutely on the stage, with the labels under it: the drawn picture's own (``label``, unless approved), then 'Mock-up'."""
    from . import mockup   # noqa: PLC0415
    from .theme import Grid, get_theme   # noqa: PLC0415
    if not mockup.applies(deck, sid, s) or (from_pptx and not box):   # with the pptx's record: only where it drew one, in its box
        return None
    cp = next((x for x in blocks if x["kind"] == "copy"), None)
    if cp is None:
        return None
    g = Grid()
    x0, x1 = g.M, g.W - g.M
    lw = (x1 - x0) * 0.38
    bx = x0 + lw + 0.35
    top = 1.9
    box = tuple(box) if box else (bx, top, x1 - bx, g.body_end - top - 0.28 - 0.18)
    pics = {slot: im for (i, slot), im in drawn.items() if i == sid and im.get("asset") in pictures}
    th = get_theme()
    copy = mockup.copy_of(deck, cp)
    sc = mockup.scene(s["title"], box, copy, pics, {"head": th.head, "body": th.body})
    rest = [x for x in blocks if x["kind"] != "copy"] + mockup.left_blocks(sc, copy)
    href = lambda slot: (_logo_uri(deck, assets_dir, slot[1]) if isinstance(slot, tuple) else   # noqa: E731  the client's logo file
                         src(pics[slot]["asset"], pictures[pics[slot]["asset"]]) if slot in pics else "")
    px = mockup.PX
    scene = (f'<div class="mock-scene"{_pa(_bp(cp))} style="position:absolute;left:{box[0] * px:.0f}px;top:{box[1] * px:.0f}px;width:{box[2] * px:.0f}px">'
             f'{mockup.svg(sc, href)}<div class="f-pills">{_mockup(_scene_picture(sc, pics), label)}</div></div>')
    body = f'<div class="body col mock-left" style="max-width:{lw * px:.0f}px">{b.blocks(rest)}</div>'
    return body, scene, "mock-ex"


def _scene_picture(sc, pics: dict) -> dict | None:
    """The first picture a mock-up scene draws that still carries its own label (not approved, not a designed panel), or None: the pptx's
    Renderer._scene_picture."""
    return next((pics[k] for k in sc.slots if k in pics and pics[k].get("status") != "approved" and not images.is_panel(pics[k])), None)


def data_uri(aid: str, path: Path) -> str:
    """A picture inline (deck.html stays one self-contained file): the derived JPEG as a data URI."""
    return "data:image/jpeg;base64," + base64.b64encode(Path(path).read_bytes()).decode()


#: Side picture widths in px on the 1920 by 1080 stage, by aspect (tall pictures are given a height): the web twin of render_pptx.SIDE.
#: Every spec.IMAGE_ASPECTS entry has its width (3:2 between 4:3 and 16:9, 1:1 at the 4:5 width); images.by_aspect keeps any other total.
PIC_SIDE = {"16:9": 560, "3:2": 530, "4:3": 500, "1:1": 460, "4:5": 460, "9:16": 360}
#: The text margin beside a side picture whose width class is not in PIC_CSS (added only when a slide uses it, so no older deck changes bytes).
PIC_SIDE_EXTRA = {530: ".pw530 header,.pw530 .body{margin-right:600px}"}


def pic_css(slides_html: str) -> str:
    """PIC_CSS, and the margin rule of each extra side width (PIC_SIDE_EXTRA) a slide in ``slides_html`` uses."""
    return PIC_CSS + "".join(css + "\n" for w, css in PIC_SIDE_EXTRA.items() if f" pw{w}" in slides_html)


def picture_markup(sid: str, s: dict, drawn: dict, pictures: dict, src, label: str, deck: dict | None = None) -> tuple:
    """The picture figures for one slide and the class the slide takes: ``(html, class)``, or ``("", "")`` when nothing is drawn. One
    markup for deck.html and HyperFrames (``src`` makes the image address). Cover-crop with object-fit, alt text, and the label on every
    picture not yet approved (a flagged one also named Flagged and outlined)."""
    got = sorted((slot, im) for (i, slot), im in drawn.items() if i == sid and im["asset"] in pictures)
    if not got:
        return "", ""

    def fig(slot, im, style=""):
        flagged = (im.get("status") == "flagged" and not spec.PICTURE_PLAN) or images.to_check(im)   # the picture plan: never the word Flagged, never the red outline (a Production picture to check is marked)
        pos = f' style="object-position:{round(im["focal"]["x"] * 100)}% {round(im["focal"]["y"] * 100)}%"' if im.get("focal") else ""
        tag = ""
        if im.get("status") != "approved" and not images.is_panel(im):   # a designed panel is not a picture: no label
            tag = f'<figcaption class="plabel{" flagged" if flagged else ""}">{_e(images.picture_label(im, label) + images.flag_suffix(im))}</figcaption>'
        return (f'<figure class="pic{" flagged" if flagged else ""}" data-slot="{_a(slot)}"{_pa(f"{sid}.{slot}")} style="{style}">'
                f'<img src="{_a(src(im["asset"], pictures[im["asset"]]))}" alt="{_a(im.get("alt") or "An illustrative picture")}"{pos}>{tag}</figure>')

    if s["type"] == "territory":
        return '<div class="pics strip">' + "".join(fig(slot, im) for slot, im in got) + "</div>", "pic-strip"
    if spec.GRAPHICS and deck is not None and spec.picture_of(s)[0] == "execution":   # deck-graphics: frames and the storyboard strip
        got_framed = _framed_markup(s, got, deck, fig, label)
        if got_framed:
            return got_framed
    slot, im = got[0]
    a = im["aspect"]
    w = images.by_aspect(PIC_SIDE, a)
    style = f"width:{w}px;aspect-ratio:{a.replace(':', '/')}"
    return f'<div class="pics side">{fig(slot, im, style)}</div>', f"pic-side pw{w}"


def _exec_sizes(body: str, dz: dict) -> str:
    """deck-looks round 3: an execution's plain copy set at the size the pptx set it (2 px a point; its answer too), in the pptx's column
    proportions, so the web's copy is as large as the PowerPoint's (it was 38 px whatever the pptx set)."""
    if 'class="body split exec"' not in body:
        return body
    cols = dz.get("cols") or []
    style = (f"grid-template-columns:{cols[0]}fr {cols[1]}fr;" if len(cols) == 2 else "") + f"--cps:{dz['copy'] * 2:g};" + \
        (f"--cpa:{dz['answer'] * 2:g};" if dz.get("answer") else "")
    return body.replace('class="body split exec"', f'class="body split exec" style="{style}"', 1)


def _body(s, b: _Slide, blocks: list, pictured: bool = False) -> str:
    """The slide body for its type (mirrors render_pptx's per-type layouts)."""
    typ = s["type"]
    pick = lambda kind: next((x for x in blocks if x["kind"] == kind), None)
    rest = lambda kind: [x for x in blocks if x["kind"] != kind]
    if typ == "chart" and pick("chart"):
        left = b.blocks([pick("chart")])
        return f'<div class="body split chart"><div class="col">{left}</div><div class="col">{b.blocks(rest("chart"))}</div></div>'
    if typ in ("territory", "territory_choice") and pick("sketch"):
        left = b.blocks(rest("sketch"))
        return f'<div class="body split side"><div class="col">{left}</div><div class="col">{b.blocks([pick("sketch")])}</div></div>'
    if typ == "execution" and pick("copy"):
        left = b.blocks(rest("copy"))
        copy = {**pick("copy"), "frame": None if (s.get("ooh") or s.get("strip")) else frame_for(s["title"])}   # a slide with its own frames (out of home, a strip) sets its copy as plain text: a poster or phone beside them took the frames' ground
        # a picture prompt is never drawn on the slide: it is the maker's brief and stays in the slide's visual (UAT round 4 slide 9)
        if (s.get("ooh") or s.get("strip")) and copy.get("lines"):   # lines beside frames (an allergen line) are one quiet footnote under them, not a dark panel; the answer stays in the notes
            left += b.rv("sb-foot", _e(" \u00b7 ".join(str(x).strip() for x in copy["lines"] if str(x).strip())), "p", 100, part=_bp(copy))
            copy = {**copy, "lines": [], "answer": ""}
        if not copy.get("lines") and not copy.get("answer"):   # nothing of the copy is left to show (its lines are the strip's captions, its answer is in the notes): no empty panel
            return f'<div class="body col">{left}</div>'
        return f'<div class="body split exec{" framed" if copy["frame"] else ""}"><div class="col">{left}</div><div class="col">{b.blocks([copy])}</div></div>'
    return f'<div class="body col">{b.blocks(blocks)}</div>'


# ---- deck-look steps 3-4 on the web (spec.LOOK_V3): the same layouts as render_pptx, in CSS ------------------------------------------
#: The layouts the web draws with their own markup under LOOK_V3 (the rest keep the per-type bodies until step 9 paints from plan boxes).
V3_WEB = ("statement_points", "reframe", "shift_line", "picture_column", "cover_image", "close", "cover_bleed", "full_bleed_statement")
PX_IN = 144   # px per inch on the 1920 x 1080 web slide


#: deck-graphics (slices 4-8): the chart and diagram layouts the web draws with their own markup under spec.GRAPHICS.
GRAPHICS_WEB = ("chart", "chart_full", "process_chevrons", "timeline_strip", "matrix_2x2", "journey_row", "grid_points")


#: deck-looks (design 10 Dec 2026): the designed text layouts (deck/designed.py), drawn here in CSS at the pptx's own sizes.
DESIGNED_WEB = ("numbered_points", "statement_quote", "big_number", "objective_panel", "native_table", "emphasis_bar", "placeholder_card", "cards")


def _web_ids() -> tuple:
    return V3_WEB + (GRAPHICS_WEB + DESIGNED_WEB if spec.GRAPHICS else ())


def _cols(dz: dict) -> str:
    """deck-looks round 3: the two columns in the proportions the pptx set them (``dz['cols']``, inches: the figure or the title as wide as
    its own lines, the words beside it taking the rest), as a ``--cols`` grid track list; '' when the pptx recorded none."""
    c = dz.get("cols") or []
    return f";--cols:{c[0]:g}fr {c[1]:g}fr" if len(c) == 2 and all(isinstance(x, (int, float)) and x > 0 for x in c) else ""


def _mk(kind: str, val: str, i: int, px: int = 0) -> str:
    """One accent marker as the pptx draws it (render_pptx._marker): the disc with the icon its pick named, else the item's number."""
    from . import graphics   # noqa: PLC0415
    inner = graphics.icon_svg(val, 0.36, "icon mk-i") if kind == "icon" and val in graphics.icons() else _e(val if kind == "number" else f"{i + 1:02d}")
    return f'<span class="mk"{f" style=--mk:{px}px" if px else ""}>{inner}</span>'


def _dz_marks(dz: dict | None, n: int) -> list | None:
    """The markers the pptx recorded for a layout that draws them only when picked (``dz['markers']``), or None."""
    m = [tuple(x) for x in (dz or {}).get("markers") or []]
    return m if len(m) == n and n else None


def _mkfg(dz: dict | None) -> str:
    fg = str((dz or {}).get("fg") or "")
    return f";--mkfg:#{fg}" if re.fullmatch(r"[0-9A-Fa-f]{6}", fg) else ""


def _designed_body(s, b: "_Slide", bl: list, lid: str, dz: dict | None) -> str:
    """deck-looks on the web: numbered_points and statement_quote as the pptx draws them (render_pptx._lay_numbered_points,
    _lay_statement_quote), at the sizes it set (``dz``: icons[sid]['design'], 2 px a point) and with the same markers. '' when the slide
    does not read as one (the caller then draws the blocks as before). The words are the blocks' own, in their order."""
    from . import designed, graphics   # noqa: PLC0415
    dz = dz or {}
    title = b.rv("title", _e(s["title"]), "h1", 220, part=b.tp())
    if lid == "numbered_points":
        got = designed.split(bl)
        if got is None or not designed.POINTS_MIN <= len(got[0]) <= designed.POINTS_MAX:
            return ""
        pts, caps, ltitle = got
        n = len(pts)
        marks = [tuple(m) for m in dz.get("markers") or []]
        if len(marks) != n:
            marks = designed.markers(pts, False)
        px = round((dz.get("text") or (22 if n <= 3 else 18)) * 2)
        parts = _point_parts([x for x in bl if x["kind"] != "small"])
        cells = ""
        for i, (pt, (kind, val)) in enumerate(zip(pts, marks)):
            b.f += 1
            mk = (graphics.icon_svg(val, 0.36, "icon mk-i") if kind == "icon" and val in graphics.icons() else _e(val if kind == "number" else f"{i + 1:02d}"))
            head = b.rv("np-h", _e(pt["heading"]), "p", 80) if pt["heading"] else ""
            cells += (f'<div class="np"{_pa(parts[i])}>{b.rv("np-m", f"<span class=mk>{mk}</span><i></i>", "div", 120)}'
                      f'{head}{b.rv("np-t", _e(pt["text"]), "p", 120)}</div>')
        mode = "rows" if (n > designed.GRID_MAX or dz.get("rows")) else ("g4" if n == 4 else f"c{min(n, 3)}")
        kick = _kick(b, ltitle) if ltitle else ""
        cap = b.rv("np-cap", _e(caps[0]), "p", 100) if caps else ""
        return (f'<div class="body v3 dz dz-np {mode} n{n}" style="--np:{px}px{f';--mkfg:#{dz["fg"]}' if re.fullmatch(r"[0-9A-Fa-f]{6}", str(dz.get("fg") or "")) else ""}">{title}<div class="np-wrap">{kick}<div class="np-grid">{cells}</div></div>'
                f'{cap}</div>')
    if lid == "big_number":
        stats = [x for x in bl if x["kind"] == "stats"]
        if len(stats) != 1 or len(stats[0].get("items") or []) != 1 or not str(stats[0]["items"][0].get("value") or "").strip():
            return ""
        it = stats[0]["items"][0]
        rest = []
        for x in bl:
            if x is stats[0]:
                continue
            if x["kind"] == "bullets":
                rest += [(str(i.get("text") if isinstance(i, dict) else i).strip(), _ip(x, n)) for n, i in enumerate(x.get("items") or [])]
            elif x["kind"] in ("text", "small", "statement", "callout") and str(x.get("text") or "").strip():
                rest.append((str(x["text"]).strip(), _bp(x)))
            elif x.get("items") or str(x.get("text") or "").strip():
                return ""
        b.f += 1
        fpx, tpx = round((dz.get("figure") or 120) * 2), round((dz.get("text") or 20) * 2)
        fig = (b.rv("bn-v", _e(it["value"]), "b", 260, part=_ip(stats[0], 0)) + (b.rv("bn-l", _e(it.get("label") or ""), "p", 100) if it.get("label") else ""))
        side = ""
        for t_, pp in rest:
            if t_:
                b.f += 1
                side += b.rv("", _e(t_), "p", 120, part=pp)
        return (f'<div class="body v3 dz dz-bn{" wide" if not side else ""}" style="--bn:{fpx}px;--bnt:{tpx}px{_cols(dz) if side else ""}">{title}<div class="bn-wrap">'
                f'<div class="bn-fig"><i class="bn-bar"></i>{fig}</div>' + (f'<div class="bn-side">{side}</div>' if side else "") + "</div></div>")
    if lid == "objective_panel":   # the target figure the objective's own words state (render_pptx._objective_facts), its date and baseline
        from .render_pptx import _objective_facts   # noqa: PLC0415
        texts = [str(x.get("text") or "") for x in bl if x["kind"] in ("callout", "text", "statement")] + \
                [str(i.get("text") if isinstance(i, dict) else i) for x in bl if x["kind"] == "bullets" for i in x.get("items") or []]
        facts = _objective_facts(texts)
        if not facts or any(x["kind"] not in ("callout", "text", "statement", "bullets", "small") for x in bl):
            return ""
        b.f += 1
        fig = _kick(b, "The target") + b.rv("bn-v", _e(facts["target"]), "b", 260)
        for lab, key in (("Baseline", "baseline"), ("By when", "date")):
            if facts.get(key):
                fig += f'<div class="bn-d">{_kick(b, lab)}{b.rv("bn-dv", _e(facts[key]), "p", 120)}</div>'
        side = ""
        for x in bl:
            if x["kind"] == "bullets":
                for n, i in enumerate(x.get("items") or []):
                    t_ = str(i.get("text") if isinstance(i, dict) else i).strip()
                    if t_:
                        b.f += 1
                        side += b.rv("", _e(t_), "p", 120, part=_ip(x, n))
            elif str(x.get("text") or "").strip():
                b.f += 1
                side += b.rv("sm" if x["kind"] == "small" else "", _e(str(x["text"]).strip()), "p", 120, part=_bp(x))
        return (f'<div class="body v3 dz dz-bn dz-ob" style="--bn:{round((dz.get("figure") or 100) * 2)}px;--bnt:{round((dz.get("text") or 22) * 2)}px{_cols(dz)}">{title}<div class="bn-wrap">'
                f'<div class="bn-fig"><i class="bn-bar"></i>{fig}</div><div class="bn-side">{side}</div></div></div>')
    if lid == "statement_quote":
        got = designed.statement(bl)
        if got is None:
            return ""
        line, italic, support, caps = got
        spx = round((dz.get("statement") or 36) * 2)
        upx = round((dz.get("support") or 18) * 2)
        b.f += 1
        mark = '<i class="sq-q">\u201c</i>' if italic else '<i class="sq-bar"></i>'
        st = b.rv("sq-s" + (" it" if italic else ""), _e(line), "p", 200, part=_text_part(bl, line))
        fig = designed.lead_figure(bl) if dz.get("figure") and not support else None   # round 4: as the pptx set it, only where it did
        if fig:
            caps = [c for c in caps if c != designed._txt(fig[2])]
        cp = "".join(b.rv("sq-c", _e(c), "p", 80, part=_text_part(bl, c)) for c in caps)
        rows = ""
        for lab, t_ in support:
            b.f += 1
            rows += f'<div class="sq-r"{_pa(_text_part(bl, t_, lab))}>{_kick(b, lab) if lab else ""}{b.rv("", _e(t_), "p", 120)}</div>'
        if fig:
            b.f += 1
            rows = (f'<div class="sq-r sq-fig"{_pa(_bp(fig[2]))}><b class="sq-fv" style="font-size:{round(dz["figure"] * 2)}px">{_e(fig[0])}</b>'
                    f'<p style="font-size:{round((dz.get("figline") or 22) * 2)}px">{_e(fig[1])}</p>'
                    + (f'<p class="sq-src">{_e(dz["figsrc"])}</p>' if dz.get("figsrc") else "") + '</div>')
        side = f'<div class="sq-side">{rows}</div>' if rows else ""
        return (f'<div class="body v3 dz dz-sq{" wide" if not rows else ""}" style="--sq:{spx}px;--sqs:{upx}px">{title}'
                f'<div class="sq-wrap"><div class="sq-main">{mark}<div>{st}{cp}</div></div>{side}</div></div>')
    if lid in ("native_table", "cards"):   # deck-looks round 2: the route choice / the approach as cards (render_pptx._lay_route_cards)
        got = designed.route_set(s, bl)
        if got is None:
            return ""
        header, rts, lines = got
        npx, lpx = round((dz.get("name") or 28) * 2), round((dz.get("text") or 22) * 2)
        tb = next((x for x in bl if x["kind"] == "table"), None)
        cards, low = "", ""
        two = any(r[2] for r in rts) and not all(r[2] for r in rts)   # round 3: the routes with their line first and larger, the others by name under them
        rmarks = _dz_marks(dz, len(rts))   # deck-graphics: a marker over each route's name, where the pptx drew one
        for i, (name, rec, line, kv) in enumerate(rts):
            b.f += 1
            own = tb is None and kv is not None   # the approach: the card is the list's item, name and line in one
            ln = b.rv("rt-l", _e(line), "p", 120, part=None if own else (_ip(kv[0], kv[1]) if kv else None)) if line else ""
            base, tag = designed.route_parts(name)
            card = (f'<div class="rt{" rec" if rec else ""}"{_pa(_ip(kv[0], kv[1]) if own else _ip(tb, i + 1))}><i class="rt-bar"></i>{_kick(b, tag, "rt-k") if tag else ""}'
                    f'{b.rv("rt-m", _mk(*rmarks[i], i), "div", 80) if rmarks else ""}{b.rv("rt-n", _e(base), "p", 120)}{ln}</div>')
            if two and not line:
                low += card
            else:
                cards += card
        foot = ""
        for t_, x in lines:
            b.f += 1
            foot += b.rv("rt-q", _e(t_), "p", 120, part=_bp(x))
        kick = _kick(b, header) if header else ""
        nh = sum(1 for r in rts if r[2]) if two else len(rts)
        lows = f'<div class="rt-row lo n{len(rts) - nh}">{low}</div>' if two else ""
        return (f'<div class="body v3 dz dz-rt" style="--rtn:{npx}px;--rtl:{lpx}px{_mkfg(dz) if rmarks else ""}">{title}{kick}<div class="rt-row n{nh}">{cards}</div>'
                f'{lows}{foot}</div>')
    if lid == "placeholder_card":   # deck-looks round 2: what a person must supply as dashed cards filling the body, as the pptx draws them
        from .render_pptx import CHIP, TAG   # noqa: PLC0415
        if not bl or any(x["kind"] != "bullets" for x in bl):
            return ""
        items = [(x, n, i) for x in bl for n, i in enumerate(x.get("items") or []) if str(i.get("text") if isinstance(i, dict) else i).strip()]
        if not items or not all(isinstance(i, dict) and i.get("human") for _, _, i in items):
            return ""
        cards = ""
        for x, n, i in items:
            b.f += 1
            cards += (f'<div class="ph"{_pa(_ip(x, n))}><div class="ph-top"><span class="ph-tag">{_e(TAG)}</span><span class="ph-chip">{_e(CHIP)}</span></div>'
                      f'{b.rv("ph-t", _e(str(i.get("text")).strip()), "p", 120)}</div>')
        k = len(items)
        cols = 1 if k == 1 else 2 if k in (2, 4) else 3
        return f'<div class="body v3 dz dz-ph">{title}<div class="ph-grid" style="--phc:{cols}">{cards}</div></div>'
    if lid == "emphasis_bar":   # deck-looks round 2: the idea set large, its words beside it under an accent bar (render_pptx._lay_emphasis)
        if any(x["kind"] not in ("statement", "text", "small") for x in bl):
            return ""
        side = ""
        for x in bl:
            t_ = str(x.get("text") or "").strip()
            if t_:
                b.f += 1
                side += b.rv("eb-" + x["kind"], _e(t_), "p", 140, part=_bp(x))
        hero = b.rv("title eb-t", _e(s["title"]), "h1", 220, part=b.tp())
        tpx, xpx = round((dz.get("title") or 54) * 2), round((dz.get("text") or 22) * 2)
        return (f'<div class="body v3 dz dz-eb{" wide" if not side else ""}" style="--ebt:{tpx}px;--ebx:{xpx}px{_cols(dz) if side else ""}"><div class="eb-wrap">{hero}'
                + (f'<div class="eb-side"><i class="eb-bar"></i><div>{side}</div></div>' if side else "") + "</div></div>")
    return ""


DESIGNED_CSS = """
.dz{display:flex;flex-direction:column}.dz h1.title{margin-bottom:12px}
.dz-np .np-wrap{flex:1;display:flex;flex-direction:column;justify-content:center;padding-bottom:40px}
.dz-np .np-grid{display:grid;column-gap:90px;row-gap:56px}
.dz-np.c2 .np-grid,.dz-np.g4 .np-grid{grid-template-columns:repeat(2,1fr)}.dz-np.c3 .np-grid{grid-template-columns:repeat(3,1fr)}
.dz-np.rows .np-grid{grid-template-columns:repeat(2,1fr);row-gap:36px}
.dz-np.c3.n5 .np-grid{grid-template-columns:repeat(6,1fr)}.dz-np.c3.n5 .np{grid-column:span 2}.dz-np.c3.n5 .np:nth-child(n+4){grid-column:span 3}
.dz-np .np-m{display:flex;align-items:center;gap:28px;margin-bottom:40px}.dz-np .np-m i{flex:1;height:1.5px;background:var(--ink)}
.dz .mk{width:90px;height:90px;border-radius:50%;background:var(--accent);color:var(--mkfg,var(--ink));display:flex;align-items:center;justify-content:center;
font:700 32px/1 var(--head);flex:none}.dz .mk svg{width:52px;height:52px}
.dz-np.rows .np{display:grid;grid-template-columns:72px 1fr;column-gap:36px;align-items:start}.dz-np.rows .np-m{margin:0;grid-row:span 2}
.dz-np.rows .np-m i{display:none}.dz-np.rows .mk{width:72px;height:72px;font-size:26px}.dz-np.rows .mk svg{width:42px;height:42px}
.dz-np .np-h{font:700 calc(var(--np) + 4px)/1.1 var(--head);margin-bottom:12px}.dz-np .np-t{font-size:var(--np);line-height:1.25}
.dz-np .np-cap{font-size:28px;color:var(--muted);margin-top:auto;padding-bottom:12px}
.dz-sq .sq-wrap{flex:1;display:grid;grid-template-columns:7fr 5fr;gap:0 90px;align-items:center;padding-bottom:40px}
.dz-sq.wide .sq-wrap{grid-template-columns:1fr}.dz-sq.wide .sq-main{max-width:1500px}
.dz-sq .sq-main{display:flex;gap:56px;align-items:stretch}.dz-sq .sq-bar{flex:none;width:20px;background:var(--accent)}
.dz-sq .sq-q{flex:none;font:700 240px/.8 var(--head);color:var(--accent);font-style:normal;margin-top:-20px}
.dz-sq .sq-s{font:700 var(--sq)/1.1 var(--head);text-wrap:balance}.dz-sq .sq-s.it{font-weight:400;font-style:italic}
.dz-sq .sq-c{font-size:28px;color:var(--muted);margin-top:26px;line-height:1.3}.dz-sq .sq-c+.sq-c{margin-top:8px}
.dz-sq .sq-side{border-left:1.5px solid var(--ink);padding-left:56px;display:flex;flex-direction:column;gap:30px}
.dz-sq .sq-side p{font-size:var(--sqs);line-height:1.3}.dz-sq .sq-fv{display:block;font:700 1em/.9 var(--head);margin-bottom:24px}.dz-sq p.sq-src{font-size:22px;color:var(--muted);margin-top:14px}
.dz-bn .bn-wrap{flex:1;display:grid;grid-template-columns:var(--cols,6fr 6fr);gap:0 90px;align-items:center;padding-bottom:40px}.dz-bn.wide .bn-wrap{grid-template-columns:1fr}
.dz-bn .bn-bar{display:block;width:172px;height:17px;background:var(--accent);margin-bottom:36px}
.dz-bn .bn-v{display:block;font:700 var(--bn)/.9 var(--head);letter-spacing:-.01em;white-space:nowrap;overflow-wrap:normal}.dz-bn .bn-l{font:700 44px/1.2 var(--body);color:var(--muted);margin-top:28px}
.dz-ob .bn-d{margin-top:34px}.dz-ob .bn-dv{font:700 56px/1.05 var(--head)}.dz-bn .bn-side p.sm{font-size:28px;color:var(--muted)}
.dz-rt .rt-row{flex:1;display:grid;gap:0 50px;margin:8px 0 36px}.dz-rt .rt-row.n2{grid-template-columns:repeat(2,1fr)}
.dz-rt .rt-row.n3{grid-template-columns:repeat(3,1fr)}.dz-rt .rt-row.n4{grid-template-columns:repeat(4,1fr)}.dz-rt .rt-row.n1{grid-template-columns:1fr}
.dz-rt .rt-row.lo{flex:none;margin-top:-14px}.dz-rt .rt-row.lo .rt{padding:56px 50px 40px}.dz-rt .rt-row.lo .rt-n{font-size:min(var(--rtn),56px);margin:0}
.dz-rt .rt{background:var(--tint);position:relative;padding:68px 50px 50px}.dz-rt .rt-bar{position:absolute;left:0;top:0;right:0;height:17px;background:var(--line)}
.dz-rt .rt.rec{background:var(--ink);color:var(--paper)}.dz-rt .rt.rec .kick{color:var(--accent)}.dz-rt .rt.rec .rt-bar{background:var(--accent)}
.dz-rt .rt-n{font:700 var(--rtn)/1.05 var(--head);margin-bottom:20px}.dz-rt .rt-l{font-size:var(--rtl);line-height:1.25}
.dz-rt .rt-q{font-size:calc(var(--rtl) + 4px);line-height:1.25;margin-bottom:8px}
.dz-eb .eb-wrap{flex:1;display:grid;grid-template-columns:var(--cols,6.9fr 5fr);gap:0 130px;align-items:center;padding-bottom:40px}.dz-eb.wide .eb-wrap{grid-template-columns:1fr}
.dz-eb h1.eb-t{font:700 var(--ebt)/1.0 var(--head);margin:0;max-width:none}.dz-eb .eb-side{display:flex;gap:46px}
.dz-eb .eb-bar{flex:none;width:13px;background:var(--accent)}.dz-eb .eb-side p{font-size:var(--ebx);line-height:1.1;margin-bottom:20px}
.dz-eb .eb-statement{font-family:var(--head)}.dz-eb .eb-small{color:var(--muted);font-size:calc(var(--ebx) * .7)!important}
.dz-sq.wide .sq-main{max-width:none}
.dz-ph .ph-grid{flex:1;display:grid;grid-template-columns:repeat(var(--phc),1fr);grid-auto-rows:1fr;gap:36px;margin:12px 0 40px}
.dz-ph .ph{border:3px dashed var(--accent-ink);padding:30px 40px;display:flex;flex-direction:column}.dark .dz-ph .ph{border-color:var(--accent)}
.dz-ph .ph-top{display:flex;justify-content:space-between;align-items:center;margin-bottom:18px}
.dz-ph .ph-tag{font:700 22px/1 var(--body);letter-spacing:.12em;color:var(--accent-ink)}
.dz-ph .ph-chip{font:700 18px/1 var(--body);letter-spacing:.08em;background:var(--accent);color:var(--paper);padding:8px 14px}
.dz-ph .ph-t{flex:1;display:flex;align-items:center;font-size:34px;line-height:1.3}
.dz-bn .bn-side{border-left:1.5px solid var(--ink);padding-left:56px;display:flex;flex-direction:column;gap:20px}.dz-bn .bn-side p{font-size:var(--bnt);line-height:1.25}
"""


def _graphics_body(s, b: "_Slide", bl: list, lid: str, deck: dict | None = None) -> str:
    """deck-graphics on the web: the same chart (inline SVG from the same ledger points, its source line, a 'Show data' table) and the same
    diagrams (boxes with real, selectable text) as the pptx, from the slide's own blocks. '' when the slide does not hold one (the caller
    then draws the blocks as before)."""
    from . import graphics, layouts   # noqa: PLC0415
    from .refs import Resolver   # noqa: PLC0415
    t = s["title"]
    title = b.rv("title", _e(t), "h1", 220, part=b.tp())
    notes = "".join(b.rv("g-note", _e(str(x.get("text", "")).strip()), "p", 100, part=_bp(x)) for x in bl
                    if x["kind"] in ("text", "small", "statement") and str(x.get("text", "")).strip())
    icon = lambda i, n, sz: b.icon(i, n, sz) if b.icons else ""   # noqa: E731
    if lid in ("chart", "chart_full"):
        ch = next((x for x in bl if x["kind"] == "chart"), None)
        if ch is None:
            return ""
        got = graphics.chart_form(ch["chart"], b.inp, Resolver(b.inp))
        src = graphics.source_line(got["points"], b.inp) if got["form"] in graphics.CHART_FORMS else None
        if not src:
            return ""
        from .theme import DEFAULT as _D, get_theme   # noqa: PLC0415
        th = get_theme(_D, ((deck or {}).get("meta") or {}).get("brand") or {})   # the deck's own theme, as the pptx; chart_marks checks 3:1
        cols = graphics.chart_marks(got["form"], got["points"], ch["chart"].get("hero"), th)
        b.f += 1
        svg = b.rv("", graphics.chart_svg(got["form"], got["points"], cols, src, ch["chart"].get("title") or t), "div", 300, part=_bp(ch))
        side = "".join(b.rv("g-cm", _e(str(x.get("text") or "")), "p", 120, part=_bp(x)) for x in bl if x["kind"] in ("text", "small", "statement", "callout") and str(x.get("text") or "").strip())
        side += "".join(b.rv("g-cm", _e(layouts._item_text(i)), "p", 100, part=_ip(x, n)) for x in bl if x["kind"] == "bullets"
                        for n, i in enumerate(x["items"]) if layouts._item_text(i).strip())
        return f'<div class="body v3 g-chartsl{" full" if lid == "chart_full" else ""}">{title}<div class="g-cols"><div>{svg}</div><div class="g-side">{side}</div></div></div>'
    items = graphics.steps_of(bl)
    stb = next((x for x in bl if x.get("kind") == "steps"), None)   # the one steps block steps_of read: its items are the diagram's cells
    sp = lambda i: _pa(_ip(stb, i))   # noqa: E731
    if lid == "process_chevrons" and items:
        b.f += 1
        cells = "".join(f'<div class="g-step"{sp(i)}>{icon(i, len(items), graphics.ICON_STEP_IN)}<div class="g-chev{" first" if i == 0 else ""}">{_e(it[0])}</div>'
                        f'<p>{_e(" ".join(c for c in it[1:] if c))}</p></div>' for i, it in enumerate(items))
        return f'<div class="body v3 g-diag">{title}<div class="g-proc" style="--n:{len(items)}">{b.rv("g-in", cells, "div", 300, part=_bp(stb))}</div>{notes}</div>'
    if lid == "timeline_strip" and items and layouts.timed_3_8(s, bl):
        j = 1 if all(len(it) > 1 and graphics.is_time(it[1]) for it in items) else 0
        b.f += 1
        cells = "".join(f'<div class="g-ph"{sp(i)}><b>{_e(" ".join(c for k, c in enumerate(it) if k != j and c))}</b><i class="g-node{" first" if i == 0 else ""}"></i>'
                        f'<span>{_e(it[j])}</span></div>' for i, it in enumerate(items))
        return f'<div class="body v3 g-diag">{title}<div class="g-tl" style="--n:{len(items)}">{b.rv("g-in", cells, "div", 300, part=_bp(stb))}</div>{notes}</div>'
    if lid == "journey_row" and items:
        b.f += 1
        cells = "".join(f'<div class="g-stage"{sp(i)}><div class="g-pill">{_e(it[0])}</div>{icon(i, len(items), graphics.ICON_STEP_IN)}'
                        f'<div class="kick">{_e(it[2] if len(it) > 2 else "")}</div><p>{_e(" ".join(c for c in [it[1]] + it[3:] if c))}</p></div>'
                        for i, it in enumerate(items))
        return f'<div class="body v3 g-diag">{title}<div class="g-jr" style="--n:{len(items)}">{b.rv("g-in", cells, "div", 300, part=_bp(stb))}</div>{notes}</div>'
    if lid == "matrix_2x2":
        tb = next((x for x in bl if x["kind"] == "table" and graphics.matrix_ok(x)), None)
        if tb is None:
            return ""
        m = tb["matrix"]
        q = lambda k: "".join(f"<p>{_e(i)}</p>" for i in m["cells"].get(k) or [])   # noqa: E731
        b.f += 1
        grid = (f'<div class="g-q lh">{q("lh")}</div><div class="g-q hh">{q("hh")}</div><div class="g-q ll">{q("ll")}</div><div class="g-q hl">{q("hl")}</div>'
                f'<span class="g-ax xl">{_e(m["x"]["low"])}</span><span class="g-ax xh">{_e(m["x"]["high"])} · {_e(m["x"]["label"])}</span>'
                f'<span class="g-ax yh">{_e(m["y"]["high"])} · {_e(m["y"]["label"])}</span><span class="g-ax yl">{_e(m["y"]["low"])}</span>')
        return f'<div class="body v3 g-diag">{title}<div class="g-mx-wrap">{b.rv("g-mx", grid, "div", 300, part=_bp(tb))}<div class="g-side">{notes}</div></div></div>'
    if lid == "grid_points":
        pts = layouts.statement_points(bl) or []
        if not pts:
            return ""
        pps = _point_parts(bl)
        cells = ""
        for i, x in enumerate(pts):
            b.f += 1
            cells += b.rv("g-gp", icon(i, len(pts), graphics.ICON_POINT_IN) + f'<b>{_e(x["heading"])}</b><p>{_e(x["text"])}</p>', "div", 140, part=pps[i])
        return f'<div class="body v3 g-diag">{title}<div class="g-grid{" two" if len(pts) == 4 else ""}">{cells}</div></div>'
    return ""


#: deck-graphics chart and diagram styles: added ONLY when one is drawn (a deck with none keeps its exact bytes).
GRAPHICS_CSS = """
.g-chartsl h1.title,.g-diag h1.title{max-width:1500px;font:700 64px/1.05 var(--head)}
.g-cols{display:grid;grid-template-columns:7fr 5fr;gap:48px;margin-top:28px}.g-chartsl.full .g-cols{grid-template-columns:8fr 4fr}
.g-side{border-left:1.5px solid var(--ink);padding-left:36px;display:flex;flex-direction:column;gap:22px}.g-side p{font-size:30px;line-height:1.25}
.g-chart svg{width:100%;height:auto;display:block}.g-chart .cl{font:400 26px var(--body);fill:var(--ink)}.g-chart .cv{font:700 26px var(--body);fill:var(--ink)}
.g-chart .base{stroke:var(--ink);stroke-width:1.5}.g-src{font-size:22px;color:var(--muted);margin-top:10px}
.g-data summary{font-size:20px;color:var(--muted);cursor:pointer}.g-data table{font-size:22px;border-collapse:collapse}.g-data td{padding:4px 18px 4px 0}
.g-diag{display:flex;flex-direction:column}.g-diag .g-note{font-size:26px;color:var(--muted);margin-top:auto;border-top:1.5px solid var(--ink);padding-top:16px}
.g-proc>.g-in{display:grid;grid-template-columns:repeat(var(--n),1fr);gap:8px;margin-top:56px}
.g-chev{background:var(--tint);border:1.5px solid var(--ink);clip-path:polygon(0 0,88% 0,100% 50%,88% 100%,0 100%,12% 50%);padding:30px 18% 30px 16%;font:700 30px/1.05 var(--head);text-align:center;min-height:150px;display:flex;align-items:center;justify-content:center}
.g-chev.first{background:var(--ink);color:var(--paper);clip-path:polygon(0 0,88% 0,100% 50%,88% 100%,0 100%)}.g-step p{font-size:28px;line-height:1.25;margin-top:22px;padding:0 8px}
.g-step svg.icon{margin:0 0 14px 12px}
.g-tl>.g-in{display:grid;grid-template-columns:repeat(var(--n),1fr);margin-top:90px;position:relative}
.g-tl>.g-in:before{content:"";position:absolute;left:calc(50% / var(--n));right:calc(50% / var(--n));top:calc(1.05em * 2 + 62px);height:1.5px;background:var(--ink)}
.g-ph{display:flex;flex-direction:column;align-items:center;text-align:center;gap:16px}.g-ph b{font:700 32px/1.05 var(--head);min-height:2.1em;display:flex;align-items:flex-end}
.g-node{width:30px;height:30px;border-radius:50%;border:3px solid var(--ink);background:var(--paper);position:relative;z-index:1}.g-node.first{background:var(--ink)}
.g-ph span{font-size:28px}
.g-jr>.g-in{display:grid;grid-template-columns:repeat(var(--n),1fr);gap:24px;margin-top:64px}.g-pill{border:2px solid var(--ink);border-radius:999px;padding:18px;text-align:center;font:700 30px var(--head)}
.g-stage p{font-size:28px;line-height:1.25}.g-stage .kick{margin-top:18px}
.g-mx-wrap{display:grid;grid-template-columns:8fr 4fr;gap:48px;margin-top:40px}
.g-mx{position:relative;display:grid;grid-template-columns:1fr 1fr;grid-template-rows:1fr 1fr;min-height:620px;margin:40px 0 40px 0}
.g-mx:before,.g-mx:after{content:"";position:absolute;background:var(--ink)}.g-mx:before{left:0;right:0;top:50%;height:2px}.g-mx:after{top:0;bottom:0;left:50%;width:2px}
.g-q{padding:22px}.g-q p{font-size:28px;line-height:1.2;margin-bottom:8px}.g-ax{position:absolute;font:700 20px var(--body);color:var(--muted)}
.g-ax.xl{left:0;top:calc(50% + 8px)}.g-ax.xh{right:0;top:calc(50% + 8px)}.g-ax.yh{left:calc(50% + 10px);top:-34px}.g-ax.yl{left:calc(50% + 10px);bottom:-34px}
.g-grid{display:grid;grid-template-columns:repeat(3,1fr);gap:48px;margin-top:48px}.g-grid.two{grid-template-columns:repeat(2,1fr)}
.g-gp{border-top:1.5px solid var(--ink);padding-top:22px}.g-gp b{display:block;font:700 34px/1.1 var(--head);margin:14px 0 10px}.g-gp p{font-size:28px;line-height:1.25}
"""


def _tz(s) -> dict | None:
    im = (((s.get("slots") or {}).get("picture") or {}).get("image")) or {}
    tz = im.get("text_zone") or {}
    return tz if tz.get("zone") else None


def _bleed_geo(cv=None) -> tuple:
    """deck-slide-size: the bleed's box and text block in inches at the deck's size (W, H, block); 16:9: BLEED_W, BLEED_H, ZONE_BLOCK."""
    if cv is None or cv.identity:
        return images.BLEED_W, images.BLEED_H, images.ZONE_BLOCK
    return cv.w_in, cv.y(images.BLEED_H), images.zone_block(cv, physical=True)


def _scrim_css(tz: dict, cv=None) -> str:
    """The pptx scrim as one CSS gradient (deck-look step 7): solid at the recorded alpha under the block plus its pad, fading to nothing."""
    BW, BH, blk = _bleed_geo(cv)
    g = images.scrim_geometry(tz["zone"], images.zone_box(tz["zone"], blk, BW, BH), BW, BH)
    r, g_, b_ = (int(tz["colour"][i:i + 2], 16) for i in (0, 2, 4))
    a = max(images.SCRIM_FLOOR, min(images.SCRIM_CAP, float(tz.get("alpha", images.SCRIM_FLOOR))))
    sx, sy, sw, sh = g["solid"]
    fx, fy, fw, fh = g["fade"]
    solid, end = {"up": (BH - sy, BH - fy), "down": (sy + sh, fy + fh), "right": (sx + sw, fx + fw), "left": (BW - sx, BW - fx)}[g["toward"]]
    to = {"up": "top", "down": "bottom", "right": "right", "left": "left"}[g["toward"]]
    c = f"{r},{g_},{b_}"
    return (f"linear-gradient(to {to},rgba({c},{a}) 0,rgba({c},{a}) {round(solid * PX_IN)}px,rgba({c},0) {round(end * PX_IN)}px)")


def _caps(text) -> str:
    """' caps' when a statement is short enough to set in capitals (the pptx rule, ``layouts.caps_ok``)."""
    from . import layouts
    t = str(text).strip()
    return " caps" if (layouts.caps_ok(t) and len(t) <= 32 and len(t.split()) <= 5) else ""   # the pptx also asks for two lines at most


def _kick(b: "_Slide", text, cls="", part=None) -> str:
    return b.rv("kick" + (" " + cls if cls else ""), _e(text), "div", 60, part=part) if str(text).strip() else ""


def _point_parts(bl: list) -> list:
    """The part id of each point ``layouts.statement_points`` reads from ``bl``, in its order (the same walk: an item per bullets or kv
    row, a block per other text block, the illustrative quote's label a caption, not a point). Padded with None, so it never runs short."""
    from . import layouts
    out, italic = [], False
    for x in bl:
        k = x["kind"]
        if k not in layouts.POINT_KINDS:
            break
        if k == "small" and x.get("basis") == "meta" and x.get("text") == spec.ILLUSTRATIVE_QUOTE and out and italic:
            continue
        if k == "bullets":
            got = [_ip(x, n) for n, i in enumerate(x.get("items") or []) if layouts._item_text(i).strip()]
        elif k == "kv":
            got = [_ip(x, n) for n, i in enumerate(x.get("items") or []) if str(i[1]).strip()]
        else:
            got = [_bp(x)] if str(x.get("text", "")).strip() else []
        if got:
            out += got
            italic = k == "quote"
    return out + [None] * len(bl) * 8


def _v3_points(bl: list) -> list:
    """(heading, text, italic, caption) for statement_points, as layouts.statement_points reads them."""
    from . import layouts
    return [(p["heading"], p["text"], p["italic"], p["caption"]) for p in (layouts.statement_points(bl) or [])]


def _v3_body(s, b: "_Slide", bl: list, lid: str, deck: dict, bleed_pt=None, dz=None) -> str:
    """The body markup of a deck-look layout (the title is part of it: these layouts place the title themselves)."""
    from .render_pptx import _FIG, _item_text, _objective_facts
    t = s["title"]
    text = lambda x: str(x.get("text", "")).strip()
    hero = b.rv("title hero" + _caps(t), _e(t), "h1", 220, part=b.tp())   # the title first: it is the first thing revealed
    if lid == "statement_points":
        title = hero.replace("title hero" + _caps(t), "title", 1)
        pts = _v3_points(bl)
        pps = _point_parts(bl)
        facts = _objective_facts([p[1] for p in pts]) if s["type"] == "objective" else None
        fig = ""
        if facts:
            b.f += 1
            fig = _kick(b, "The target") + b.rv("fig-v", _e(facts["target"]), "b", 200)
            for lab, key in (("Baseline", "baseline"), ("By when", "date")):
                if facts.get(key):
                    fig += _kick(b, lab) + b.rv("fig-d" + _caps(facts[key]), _e(facts[key]), "b", 120)
            fig = f'<div class="fig">{fig}</div>'
        rows = ""
        off = 1 if (b.icons and not facts and len(pts) > 2 and len(b.icons) == len(pts) - 1) else 0   # the pptx left the anchor point without one
        for i, (h, x, it, cap) in enumerate(pts):
            b.f += 1
            inner = ((b.icon(i - off, len(pts) - off, 0.5) if i >= off else "") if b.icons else "") + (_kick(b, h) if h else "") + b.rv("pt-t" + (" it" if it else ""), _e(x), "p", 120) + (f'<p class="capn">{_e(cap)}</p>' if cap else "")
            rows += f'<div class="pt"{_pa(pps[i])}>{inner}</div>'
        return (f'<div class="body v3 v3sp"><div class="sp-l">{title}{fig}</div>'
                f'<div class="sp-r">{rows}</div></div>')
    if lid == "reframe":
        line = "".join(b.rv("lead", _e(text(x)), "p", 160, part=_bp(x)) for x in bl if x["kind"] in ("statement", "text") and text(x))
        notes = [(k, v, _ip(x, n)) for x in bl if x["kind"] == "kv" for n, (k, v) in enumerate(x["items"])] + [("", text(x), _bp(x)) for x in bl if x["kind"] == "small" and text(x)]
        b.f += 1
        row = "".join(f'<div class="note"{_pa(pp)}>{_kick(b, k)}{b.rv("", _e(v), "p", 120)}</div>' for k, v, pp in notes)
        if not notes and less_text.row_moved(deck, s):   # deck-less-text: the notes row went to the notes: close up as the pptx does
            return (f'<div class="body v3 v3rf rf-open" style="display:grid;grid-template-columns:7fr 5fr;gap:48px;align-items:center">'   # inline: no new CSS bytes
                    f'<div>{hero}</div><div style="border-left:1.5px solid var(--ink);padding-left:36px">{line}</div></div>')
        return (f'<div class="body v3 v3rf">{hero}{line}'
                + (f'<div class="row n{len(notes)}">{row}</div>' if notes else "") + "</div>")
    if lid == "shift_line":
        ft = next(x for x in bl if x["kind"] == "fromto")
        sup = "".join(b.rv("sup", _e(text(x)), "p", 100, part=_bp(x)) for x in bl if x["kind"] in ("text", "small") and text(x))
        b.f += 1
        stops = b.rv("stops", '<i class="dot from"></i><i class="bar"></i><i class="dot to"></i>', "div", 260)
        cols = (f'<div class="cols"><div>{_kick(b, "From", "mute")}{b.rv("val from" + _caps(ft["from"]), _e(ft["from"]), "p", 160, part=_bp(ft))}{sup}</div>'
                f'<div>{_kick(b, "To")}{b.rv("val" + _caps(ft["to"]), _e(ft["to"]), "p", 160, part=_bp(ft))}</div></div>')
        rtb = ""
        for x in bl:
            if x["kind"] == "bullets":
                b.f += 1
                rtb += _kick(b, x.get("title") or "", part=_bp(x)) + "".join(b.rv("", _e(_item_text(i)), "p", 90, part=_ip(x, n)) for n, i in enumerate(x["items"]) if _item_text(i).strip())
        return (f'<div class="body v3 v3sl">{hero}{stops}{cols}'
                + (f'<div class="rtb">{rtb}</div>' if rtb else "") + "</div>")
    if lid == "picture_column":
        out = hero
        for x in bl:   # deck-more-pictures: a proposition's shift first, its words whole, as the pptx sets it
            if x["kind"] == "fromto":
                for lab, key, cls in (("From", "from", "lead from"), ("To", "to", "lead")):
                    if str(x.get(key) or "").strip():
                        out += _kick(b, lab, "mute" if key == "from" else "") + b.rv(cls, _e(str(x[key]).strip()), "p", 140, part=_bp(x))
        for x in bl:
            k = x["kind"]
            if k in ("statement", "text") and text(x):
                b.f += 1
                out += b.rv("lead", _e(text(x)), "p", 140, part=_bp(x))
            elif k == "copy":
                b.f += 1
                out += "".join(b.rv("copyline", _e(c), "p", 140, part=_bp(x)) for c in x.get("lines") or []) + _kick(b, x.get("answer") or "")
        pts = []
        for x in bl:
            if x["kind"] == "kv":
                pts += [(k, v, _ip(x, n)) for n, (k, v) in enumerate(x["items"])]
            elif x["kind"] == "bullets":
                pts += [((x.get("title") or "") if n == 0 else "", _item_text(i), _ip(x, n)) for n, i in enumerate(x["items"])]
            elif x["kind"] in ("small", "callout") and text(x):
                pts.append(("", text(x), _bp(x)))
        for k, v, pp in pts:
            b.f += 1
            out += f'<div class="pt"{_pa(pp)}>{_kick(b, k)}{b.rv("", _e(v), "p", 120)}</div>'
        grid = ""
        if spec.GRAPHICS:   # deck-graphics: a two-column table's rows at the column's foot, as the pptx draws them (and its icons)
            from .graphics import ICON_ROW_IN
            for x in bl:
                rows = x.get("rows") or []
                if x["kind"] != "table" or len(rows) < 2 or not all(len(r) == 2 for r in rows):
                    continue
                b.f += 1
                cells = f'<div class="pc-gr pc-gh">{_kick(b, rows[0][0])}{_kick(b, rows[0][1])}</div>'
                for n, r in enumerate(rows[1:]):
                    ic = b.icon(n, len(rows) - 1, ICON_ROW_IN) if b.icons else ""
                    cells += f'<div class="pc-gr"{_pa(_ip(x, n + 1))}>{b.rv("pc-k", ic + _e(r[0]), "div", 90)}{b.rv("", _e(r[1]), "p", 90)}</div>'
                grid += f'<div class="pc-grid"{_pa(_bp(x))}>{cells}</div>'
        out += grid
        return f'<div class="body v3 v3pc{" nopts" if not (pts or grid) else ""}">{out}</div>'
    if spec.GRAPHICS and lid in DESIGNED_WEB:
        return _designed_body(s, b, bl, lid, dz)
    if spec.GRAPHICS and lid in GRAPHICS_WEB:
        return _graphics_body(s, b, bl, lid, deck)
    if lid in ("cover_bleed", "full_bleed_statement"):   # the words on the picture's measured zone, in the recorded colour
        tz = _tz(s) or {"zone": "bottom_left", "text": "FAF7F1"}
        cv = themes.canvas_of(deck)
        BW, BH, blk = _bleed_geo(cv)
        x, y, w, h = images.zone_box(tz["zone"], blk, BW, BH)
        v = tz["zone"].split("_")[0]
        SH = cv.h_in   # G4 UAT: 'bottom' is from the slide's foot, not the picture's: the block sat 94 px low, under the footer strip
        # G4 UAT: a middle zone was a box of the block's height with the body's overflow hidden, so a lead the browser wraps one line longer
        # than the pptx lost its last line; it is centred on the block's middle instead and grows both ways, as a bottom one grows up
        pos = f"left:{round(x * PX_IN)}px;width:{round(w * PX_IN)}px;" + (f"bottom:{round((SH - y - h) * PX_IN)}px" if v == "bottom" else f"top:{round(y * PX_IN)}px" if v == "top" else f"top:{round((y + h / 2) * PX_IN)}px;transform:translateY(-50%)")
        lead = "".join(b.rv("lead", _e(text(x_)), "p", 160, part=_bp(x_)) for x_ in bl if text(x_))
        kick = _kick(b, _kicker(deck["meta"])) if lid == "cover_bleed" else ""
        hpt, lpt = (list(bleed_pt or []) + [None, None])[:2]   # package 49: the pptx's own sizes, the title at the zone's top as the pptx sets it
        sz = (f";--hpx:{round(hpt * 2)}px;--hmt:0px;--hmb:50px" if hpt else "") + (f";--lpx:{round(lpt * 2)}px" if lpt else "")
        return f'<div class="body v3 v3bl" style="{pos};color:#{tz["text"]};--fg:#{tz["text"]}{sz}">{kick}{hero}{lead}</div>'
    if lid == "cover_image":
        lead = "".join(b.rv("lead" + (" small" if x["kind"] == "small" else ""), _e(text(x)), "p", 160, part=_bp(x)) for x in bl if text(x))
        return f'<div class="body v3 v3cv">{_kick(b, _kicker(deck["meta"]))}{hero}{lead}</div>'
    if lid == "close":
        import re as _re
        stat, lead, rows = None, "", ""
        cmarks = _dz_marks(dz, sum(len(x.get("items") or []) if x["kind"] in ("bullets", "kv") else 1 for x in bl if x["kind"] in ("bullets", "kv", "card")))
        ri = 0
        for x in bl:
            if x["kind"] in ("statement", "text", "small") and text(x):
                mm = _re.match(r"^([^:]{2,40}):\s*(.+)$", text(x))
                if stat is None and mm and _FIG.search(mm.group(2)):
                    b.f += 1
                    stat = _kick(b, mm.group(1)) + b.rv("fig-v sm", _e(mm.group(2)), "b", 200, part=_bp(x))
                else:
                    lead += b.rv("lead", _e(text(x)), "p", 140, part=_bp(x))
            elif x["kind"] in ("bullets", "kv", "card"):
                items = x.get("items") or [{"text": text(x), "human": x.get("human")}]
                ipart = (lambda n, _x=x: _ip(_x, n)) if x.get("items") else (lambda n, _x=x: _bp(_x))   # a card is one part, a list's rows are each one
                for n, i in enumerate(items):
                    b.f += 1
                    hum = isinstance(i, dict) and i.get("human")
                    words = f"{i[0]}: {i[1]}" if isinstance(i, (list, tuple)) else _item_text(i)
                    head = _kick(b, x.get("title") or "") if n == 0 and x.get("title") else ""
                    if cmarks and ri < len(cmarks):   # deck-graphics: the marker the pptx drew before this next step
                        rows += (f'<div class="row mkr"{_pa(ipart(n))}>{b.rv("", _mk(*cmarks[ri], ri), "div", 80)}<div>{head}'
                                 f'{b.rv("", _e(words), "p", 100)}</div></div>')
                    else:
                        rows += f'<div class="row{" todo" if hum else ""}"{_pa(ipart(n))}>{head}{_kick(b, "To supply") if hum else ""}{b.rv("", _e(words), "p", 100)}</div>'
                    ri += 1
        dz = dz or {}
        sz = (f' style="--clr:{round(dz["text"] * 2)}px' + (f';--cll:{round(dz["lead"] * 2)}px' if dz.get("lead") else "")
              + (f';--clh:{round(dz["title"] * 2)}px' if dz.get("title") else "") + (_mkfg(dz) if cmarks else "") + '"') if dz.get("text") else ""
        if not rows:   # no next steps: the ask across the whole width, as the PowerPoint sets it (render_pptx._lay_close_v3)
            sz = (' style="' + ";".join(f"--{k}:{round(dz[n] * 2)}px" for k, n in (("cll", "lead"), ("clh", "title")) if dz.get(n)) + '"'
                  if dz.get("lead") or dz.get("title") else "")
            return f'<div class="body v3 v3cl"{sz}>{hero}<div class="grid one"><div class="l">{stat or ""}{lead}</div></div></div>'
        return (f'<div class="body v3 v3cl"{sz}>{hero}'
                f'<div class="grid"><div class="l">{stat or ""}{lead}</div><div class="r">{rows}</div></div></div>')
    return ""


LOOK_V3_LAYOUT_CSS = """
.v3 .kick{font:700 26px/1.25 var(--body);color:var(--accent-ink);margin-bottom:6px}.dark .v3 .kick{color:var(--accent)}.v3 .kick.mute{color:var(--muted)}
.v3 h1.title{max-width:none;text-wrap:balance}.v3 .hero{font:700 104px/.95 var(--head);letter-spacing:0}.v3 .caps{text-transform:uppercase}
.v3sp,.v3rf,.v3sl{border-left:1.5px solid var(--ink);border-right:1.5px solid var(--ink);margin-top:-14px}
.v3sp{display:grid;grid-template-columns:5fr 7fr}
.v3sp .sp-l{display:flex;flex-direction:column;justify-content:space-between;padding:20px 36px 20px 29px;border-right:1.5px solid var(--ink)}
.v3sp .sp-l h1.title{font:700 64px/1.05 var(--head)}
.v3 .fig-v{display:block;font:700 200px/.9 var(--head);letter-spacing:-.01em}.v3 .fig-v.sm{font-size:80px;line-height:1}.v3 .fig-d{display:block;font:700 56px/1 var(--head)}
.v3sp .sp-r{display:flex;flex-direction:column;justify-content:center;padding:0 29px 0 36px}
.v3sp .pt{padding:34px 0}.v3sp .pt+.pt{border-top:1.5px solid var(--ink)}
.v3sp .pt-t{font-size:44px;line-height:1.2}.v3sp .pt-t.it{font-style:italic}.v3 .capn{font-size:24px;color:var(--muted);margin-top:8px}
.v3rf{display:flex;flex-direction:column;padding:56px 29px 24px}
.v3rf .lead{font-size:46px;line-height:1.2;margin-top:44px;max-width:1500px}
.v3rf .row{margin-top:auto;border-top:1.5px solid var(--ink);padding-top:34px;display:grid;grid-template-columns:7fr 5fr;gap:48px}
.v3rf .row.n1{grid-template-columns:8fr 4fr}.v3rf .row .note+.note{border-left:1.5px solid var(--ink);padding-left:36px}
.v3rf .note p{font-size:34px;line-height:1.3}
.v3sl{display:flex;flex-direction:column;padding:40px 29px 24px}
.v3sl .stops{display:flex;align-items:center;margin:56px 0 40px}.v3sl .bar{flex:1;height:8px;background:var(--ink)}
.v3sl .dot{width:24px;height:24px;border-radius:50%;flex:none}.v3sl .dot.from{border:3px solid var(--ink);background:var(--paper)}.v3sl .dot.to{background:var(--accent)}
.v3sl .cols{display:grid;grid-template-columns:1fr 1fr}.v3sl .cols>div+div{border-left:1.5px solid var(--ink);padding-left:36px}
.v3sl .val{font:700 76px/.95 var(--head)}.v3sl .val.from{color:var(--muted)}.v3sl .sup{font-size:32px;line-height:1.3;margin-top:20px}
.v3sl .rtb{margin-top:auto;border-top:1.5px solid var(--ink);padding-top:30px}.v3sl .rtb p{font-size:38px;line-height:1.25}
.v3pc{display:flex;flex-direction:column}.v3pc.nopts{justify-content:safe center;padding-bottom:120px}
.v3pc .lead{font-size:calc(var(--s)*44px);line-height:1.25;margin-top:calc(var(--s)*48px)}.v3pc .copyline{font:700 calc(var(--s)*52px)/1.05 var(--head);margin-top:calc(var(--s)*36px)}
.v3pc .pt{border-top:1.5px solid var(--ink);padding-top:28px;margin-top:auto}.v3pc .pt+.pt{margin-top:36px}.v3pc .pt p{font-size:36px;line-height:1.25}
.dark .v3pc .pt{border-color:var(--dark-text)}
.v3cv{display:flex;flex-direction:column;justify-content:center;padding-bottom:80px}.v3cv .hero{font-size:100px;margin:24px 0 44px}
.v3cv .lead{font-size:44px;line-height:1.2}.v3cv .lead.small{font-size:28px;color:var(--muted)}
.v3cl .hero{font-size:var(--clh,84px);margin:24px 0 36px}.v3cl .grid{display:grid;grid-template-columns:4fr 8fr;border-top:1.5px solid var(--ink);padding-top:36px}
.v3cl .grid.one{grid-template-columns:1fr}.v3cl .r{border-left:1.5px solid var(--ink);padding-left:36px;display:flex;flex-direction:column;gap:22px}
.v3cl .row p{font-size:var(--clr,30px);line-height:1.25}.v3cl{display:flex;flex-direction:column}.v3cl .grid{flex:1}.v3cl .row.todo{outline:2px dashed var(--accent-ink);outline-offset:0;padding:18px 24px}
section.slide .body.v3cl h1.hero{font-size:var(--clh,84px)}.l-close .body.v3cl{max-width:none}
.dark .v3cl .grid,.dark .v3cl .r{border-color:var(--dark-text)}
.v3cl .lead{font-size:var(--cll,36px);line-height:1.25;margin-top:24px}.v3cl .l{display:flex;flex-direction:column;justify-content:center}.v3cl .r{justify-content:center}
.pics.col{position:absolute;top:0;bottom:0;width:720px;z-index:1}.pics.col.left{left:0}.pics.col.right{right:0}
.pics.col .pic{height:100%;aspect-ratio:auto;border-radius:0}
.pics.col .plabel{bottom:112px;left:72px}.pics.col.right .plabel{left:auto;right:72px}
.pic-col-left{padding-left:814px}.pic-col-right{padding-right:814px}.pic-col-right .flags{right:814px}
.v3.v3cv h1.title,.v3.v3pc h1.title{max-width:none}
.pics.bleed{position:absolute;left:0;top:0;width:1920px;height:986px;z-index:1}.pics.bleed .pic{width:100%;height:100%;aspect-ratio:auto;border-radius:0}
.pics.bleed .scrim{position:absolute;inset:0;z-index:2;pointer-events:none}.pics.bleed .plabel{z-index:3}
.pics.bleed.lab-top-right .plabel{top:108px;right:72px;left:auto;bottom:auto}.pics.bleed.lab-top-left .plabel{top:108px;left:72px;bottom:auto}
.pics.bleed.lab-bottom-right .plabel{bottom:72px;right:72px;left:auto}.pics.bleed.lab-bottom-left .plabel{bottom:72px;left:72px}
.v3bl{position:absolute;z-index:4;display:flex;flex-direction:column;overflow:visible}.v3bl .hero{font-size:100px;margin:16px 0 36px;color:inherit}.v3bl .lead{font-size:44px;line-height:1.2;color:inherit}
.v3bl[style*="--hpx"] .hero{font-size:var(--hpx);margin:0 0 var(--hmb)}.v3bl[style*="--lpx"] .lead{font-size:var(--lpx)}   /* package 49: the pptx's own sizes, over the type's title rule (.t-idea h1.title set 84 px, 70 px down) */
.v3bl .kick{color:inherit}.pic-bleed .flags{z-index:5}
"""


def _logo_uri(deck, assets_dir, aid: str) -> str:
    """A logo asset's file as a data URI (a mock-up's sign-off), or '' when the run folder does not hold it."""
    rec = (deck.get("assets") or {}).get(aid) or {}
    f = Path(assets_dir) / rec["file"] if assets_dir and rec.get("file") else None
    if not (f and f.is_file()):
        return ""
    import base64   # noqa: PLC0415
    return f"data:{rec.get('mime') or 'image/png'};base64,{base64.b64encode(f.read_bytes()).decode()}"


def _cover_logo(deck, assets_dir, dark: bool = False) -> str | None:
    """The cover's logo markup: the client's logo the look cleared (``meta.theme.logo``, a PNG deck asset, as an image with alt text), else the
    ``--brand`` file's inline SVG. Placement ``none`` means no logo. On a ``dark`` slide the treatment that reads there (``logo.on_dark``)."""
    lg = (deck["meta"].get("theme") or {}).get("logo")
    if lg:
        aid = (lg.get("on_dark") or {}).get("asset") if dark and (lg.get("on_dark") or {}).get("asset") else lg.get("asset")
        rec = (deck.get("assets") or {}).get(aid) or (deck.get("assets") or {}).get(lg.get("asset")) or {}   # a lost treatment: the logo as before
        f = Path(assets_dir) / rec["file"] if assets_dir and rec.get("file") else None
        if lg.get("placement") == "none" or not (f and f.is_file()):
            return None
        import base64   # noqa: PLC0415
        return (f'<img alt="{_a(deck["meta"].get("client", "Client"))} logo" style="height:110px;width:auto;display:block" '
                f'src="data:image/png;base64,{base64.b64encode(f.read_bytes()).decode()}">')
    return (deck["meta"].get("brand") or {}).get("logo_dark_svg")


def slide_views(deck, inp, findings: list | None = None, assets_dir=None, pictures: dict | None = None, src=None, placed: set | None = None,
                icons: dict | None = None, clean: bool = False) -> list:
    """Per slide, in order: id, number, type, dark, inner markup, notes, build-step count and, per
    step, the latest reveal delay (ms) up to and including it."""
    numfmt.set_units(deck)   # finish fixes: a metric market's imperial figures read in metric (render time only)
    failed = {}
    for f in findings or []:
        if f["level"] == "error" and f.get("slide"):
            failed.setdefault(f["slide"], set()).add(f["check"])
    n_human = sum(1 for s in deck["slides"].values() if s["status"] == "needs_human")
    audience = deck["meta"].get("audience", "review")
    out = []
    # Pictures (deck-frames-in): the same slots the pptx draws; with pictures None nothing is drawn and the markup is as it was.
    drawn = {k: v for k, v in images.drawn(deck, audience).items() if placed is None or k in placed} if pictures else {}
    # (only what the pptx drew: one content in every format)
    if clean:   # as the pptx: an export carries no Flagged mark or red outline
        drawn = images.unflag(drawn)
    plabel = ((deck["meta"].get("preferences") or {}).get("picture_approval") or {}).get("label") or "Illustrative"
    src = src or data_uri
    for n, sid in enumerate(deck["order"], 1):
        s = deck["slides"][sid]
        pic_html, pic_cls = picture_markup(sid, s, drawn, pictures or {}, src, plabel, deck=deck) if drawn else ("", "")
        b = _Slide(inp, sid)
        if icons and sid in icons:   # deck-graphics: exactly the icons the pptx drew (render_pptx's ``icons``)
            b.icons = list(icons[sid]["ids"])
            b.kv_icons = icons[sid].get("layout") in ("territory", "territory_wide", "frames_strip") and bool(s.get("graphic"))
        v3 = bool(spec.LOOK_V3)
        dark = s["type"] in (dark_types(v3) if v3 else DARK_TYPES)
        logo = _cover_logo(deck, assets_dir, dark) if s["type"] in ("title",) + spec.CLOSE_LOGO_TYPES else None   # the close is signed too (decision 4)
        kick = (b.rv("brand-logo", logo, "div", 160) if logo and s["type"] == "title" else
                b.rv("kicker", _e(KICKERS[s["type"]] or _kicker(deck["meta"])), "div", 120) if s["type"] in KICKERS else "")
        if v3 and s["type"] != "title":   # deck-look: the section band replaces the kicker (and the accent tick): a topic, never the title
            lab = band_label(s, deck["meta"])
            kick = f'<div class="band">{_e(lab)}</div>' if lab else '<div class="band empty"></div>'
        lay = s.get("layout") or {}
        planned = bool(lay.get("blocks_sha") and lay["blocks_sha"] == blocks_sha(s, audience))
        _sb = less_text.shown(s, _tagged(sid, s, audience), audience)   # deck-less-text: an answer in the notes is off the work (package 64: each block knows its part id)
        v3lid = lay["id"] if (v3 and planned and lay.get("id") in _web_ids()) else None
        fell = ((icons or {}).get(sid) or {}).get("fell_to")
        if v3 and fell:   # the pptx drew another picture layout than the plan's (B2, B3): the web draws the same one, so the picture is kept
            v3lid = fell if fell in _web_ids() else None
        if pic_cls.split(" ")[0] in ("pic-ooh", "pic-sb"):   # frames of its own (out of home, a storyboard strip) take the slide's foot: a layout that sets its own picture column cannot share it
            v3lid = None
        if v3lid in GRAPHICS_WEB and spec.GRAPHICS:   # a chart or diagram the slide cannot hold here: the blocks as before
            probe = _Slide(inp)
            probe.icons = b.icons
            if not _graphics_body(s, probe, _sb, v3lid, deck):
                v3lid = None
        if v3lid in DESIGNED_WEB and not _designed_body(s, _Slide(inp), _sb, v3lid, None):   # deck-looks: a slide that no longer reads as one
            v3lid = None
        mock = (_mock_markup(sid, s, b, deck, _sb, drawn, pictures or {}, src, (icons or {}).get(sid, {}).get("mockup_box"),
                             icons is not None, assets_dir, plabel) if spec.MOCKUPS else None)
        if mock:   # spec.MOCKUPS: the execution as the work in situ, the same scene the pptx paints (deck/mockup.py)
            title = b.rv("title", _e(s["title"]), "h1", 220, part=b.tp())
            body, pic_html, pic_cls = mock
        elif v3lid:   # deck-look: the layout places its own title; the band stays in the header (none on the cover and the close)
            if v3lid in ("cover_image", "close"):
                kick = b.rv("brand-logo", logo, "div", 160) if logo else ""   # the client's logo, as the pptx draws it on these layouts
            title = ""
            body = _v3_body(s, b, _sb, v3lid, deck, (icons or {}).get(sid, {}).get("bleed_pt"), (icons or {}).get(sid, {}).get("design"))
            if pic_html and v3lid in ("cover_bleed", "full_bleed_statement"):
                import re as _re
                tz = _tz(s) or {"zone": "bottom_left", "colour": "1B2430", "alpha": images.SCRIM_FLOOR}
                corner = images.label_corner(tz["zone"]).replace("_", "-")
                pic_html = _re.sub(r' style="width:\d+px;aspect-ratio:[\d/]+"', "", pic_html.replace(
                    '<div class="pics side">', f'<div class="pics bleed lab-{corner}"><i class="scrim" style="background:{_scrim_css(tz, themes.canvas_of(deck))}"></i>', 1), count=1)
                pic_cls = "pic-bleed"
                kick = ""
            elif pic_html and v3lid in ("picture_column", "cover_image"):
                side = "right" if v3lid == "cover_image" else _pic_sides(deck).get(sid, "left")
                import re as _re
                pic_html = _re.sub(r' style="width:\d+px;aspect-ratio:[\d/]+"', "", pic_html.replace('<div class="pics side">', f'<div class="pics col {side}">', 1), count=1)
                pic_cls = f"pic-col pic-col-{side}"
        else:
            title = b.words(s["title"], "title", "h1", part=b.tp()) if dark else b.rv("title", _e(s["title"]), "h1", 220, part=b.tp())
            body = _body(s, b, _sb, bool(pic_html))
            dz = (icons or {}).get(sid, {}).get("design") or {}
            if s["type"] == "execution" and dz.get("copy") and not pic_html:   # deck-looks round 3: the copy at the pptx's size and columns
                body = _exec_sizes(body, dz)
        foot = "" if (v3 and s["type"] != "title") else f'<span>{_e(s["section"])}</span>'   # the band carries the section
        if s.get("footnotes"):
            foot += f'<span class="src">{export_clean.sources_line(deck, s["footnotes"], clean)}</span>'   # '(appendix)' only where the file has the page
        if spec.PITCH_READY and pitch_ready.draft_tag(deck, clean):   # pitch-ready: a small muted tag in the footer, review only, never a banner (the list: meta.needs_you)
            foot += f'<span class="src draft-tag">{_e(pitch_ready.DRAFT_TAG)}</span>'
        foot += f'<span class="num">{n}</span>'
        flags = ""
        if n_human and not clean and not spec.PITCH_READY:
            flags += f'<span class="draft">DRAFT · {"needs a person" if s["status"] == "needs_human" else f"{n_human} slides need a person"}</span>'
        if sid in failed and audience != "client" and not clean and not spec.FINISH:   # finish fixes: the notes say it (spec.review_lines)
            flags += f'<span class="failed">CHECK FAILED: {_e(", ".join(sorted(failed[sid])))}</span>'
        nmv = less_text.moved_words(s, audience) if (less_text.on() and not clean and audience != "client") else 0
        if nmv:   # deck-less-text: Review sees where the words went (a review aid: never in a clean or client file)
            flags += notes_chip(nmv)
        head = f"<header>{kick}{title}</header>" if (kick or title) else ""
        inner = (f'<div class="flags">{flags}</div>{head}{body}{pic_html}'
                 f'<footer>{foot}</footer>')
        notes = (export_clean.notes_of(s.get("notes")) if clean else (s.get("notes") or "")) + ("" if clean else f"\n\nSlide id {sid} · status {s['status']} · requirements {', '.join(s.get('requirements') or []) or 'none'}")
        lt = less_text.notes_sections(s, audience, clean) if less_text.on() else []
        if lt:   # deck-less-text: what left the slide first, grouped under its headings, then the slide's own notes (as in the pptx notes)
            notes = less_text.notes_text(lt) + ("\n\n" + notes if notes.strip() else "")
        if spec.answer_notes(s) and not less_text.answer_aside(s, audience):   # the answer kept off the slide, as in the pptx notes
            notes += "\n\n" + spec.answer_notes(s)
        if planned and spec.moved_map(s, audience) and not less_text.on():   # the points the plan moved off the slide: verbatim, with their refs, as in the pptx notes
            from . import layouts
            notes += "\n\nMoved from the slide:\n" + "\n".join(layouts.moved_line(t_, r_, clean) for t_, r_ in layouts.moved_texts(s) if not (clean and spec.unresolved_line(t_)))
        rv = None if clean else spec.review_lines(s, audience, failed.get(sid))   # finish fixes: check ids, internal notes and the picture prompt, never on the slide (a clean export carries none)
        if rv:
            notes += "\n\nFor the agency:\n" + "\n".join(rv)
        if planned and lay.get("id") == "big_statement" and not _sb:   # deck-carry: a slide left with its title alone sets it large, never an empty body
            pic_cls = (pic_cls + " title-only").strip()
        pt = (deck["meta"].get("layout_title_pt") or {}).get(lay.get("id")) if planned else None
        out.append({"layout": lay["id"] if planned else None, "tpt": f' style="--tpt:{pt * 2}px"' if (spec.LOOK_V2 and pt) else "", "id": sid, "n": n, "type": s["type"], "section": s["section"], "dark": dark, "cls": pic_cls, "calm": ((s.get("graphic") or {}).get("animation") == "none"),
                    "title": s["title"], "html": inner, "notes": notes, "steps": b.f, "status": s["status"],
                    "last": [max(v for k, v in b.last.items() if k <= f) for f in range(b.f + 1)]})
    return out


def notes_chip(n: int) -> str:
    """deck-less-text: the "N words in the notes" chip on a slide that moved words (inline style: a deck with none keeps its exact bytes)."""
    return (f'<span class="notes-chip" data-notes-words="{n}" title="Moved to the speaker notes, verbatim" '
            f'style="font-weight:600;opacity:.75">{n} word{"" if n == 1 else "s"} in the notes</span>')


#: deck-graphics icon styles: added ONLY when an icon is drawn (a deck with none keeps its exact bytes). The stroke is currentColor: the text token.
ICON_CSS = """
svg.icon{display:block;color:inherit;flex:none}
.b-table td svg.icon{display:inline-block;vertical-align:middle;margin:-6px 22px 0 0}
.v3sp .pt svg.icon{margin-bottom:22px}
.v3pc .pc-grid{margin-top:auto}.v3pc .pc-gr{display:grid;grid-template-columns:2fr 3fr;gap:28px;align-items:center;padding:22px 0}
.v3pc .pc-gr+.pc-gr{border-top:1.5px solid var(--ink)}.v3pc .pc-gh{padding-top:0}
.v3pc .pc-k{display:flex;align-items:center;gap:22px;font:700 44px/1.05 var(--head)}.v3pc .pc-gr p{font-size:38px;line-height:1.2}
"""

def graphics_css(markup: str) -> str:
    """The deck-graphics styles the markup needs, each ONLY when its markup is present (a deck with none keeps its exact bytes). One rule for
    deck.html and the HyperFrames project."""
    return ((ICON_CSS if ('data-icon="' in markup or 'class="pc-grid"' in markup) else "")
            + (FRAME_CSS if 'class="mockup"' in markup else "")
            + (GRAPHICS_CSS if ('class="body v3 g-diag"' in markup or 'class="body v3 g-chartsl' in markup) else "")
            + (DESIGNED_CSS if 'class="body v3 dz ' in markup else "")
            + (EXEC_CSS if 'class="body split exec" style="' in markup else "")
            + (MARKER_CSS if ('class="row mkr"' in markup or 'class="rv rt-m"' in markup or '<dt><svg' in markup) else ""))


#: deck-graphics: the markers a pick adds to a close's next steps, the route cards and a territory's labelled rows (only when drawn).
MARKER_CSS = """
.v3cl .row.mkr{display:grid;grid-template-columns:72px 1fr;column-gap:32px;align-items:center}
.v3cl .mk{width:72px;height:72px;border-radius:50%;background:var(--accent);color:var(--mkfg,var(--ink));display:flex;align-items:center;justify-content:center;font:700 26px/1 var(--head)}
.v3cl .mk svg{width:42px;height:42px}.dz-rt .rt-m{margin-bottom:36px}.dz-rt .rt-row.lo .rt{display:flex;align-items:center;gap:32px}.dz-rt .rt-row.lo .rt-m{margin:0}
.dz-rt .rt-row.lo .mk{width:64px;height:64px;font-size:24px}.dz-rt .rt-row.lo .mk svg{width:38px;height:38px}.dz-rt .mk{width:80px;height:80px}.dz-rt .mk svg{width:46px;height:46px}
.b-kv dt .icon{width:52px;height:52px;vertical-align:middle;margin-right:18px}
"""


#: deck-looks round 3: an execution's copy at the pptx's sizes (``_exec_sizes``), only where the pptx recorded them.
EXEC_CSS = """
.exec[style*="--cps"] .copy p{font-size:calc(var(--s)*var(--cps)*1px)}.exec[style*="--cpa"] .copy .answer{font-size:calc(var(--s)*var(--cpa)*1px)}
"""


#: deck-graphics frame and strip styles: added ONLY when a frame is drawn. Bezels in the ink token; the window keeps the picture's aspect.
FRAME_CSS = """
.mockup{display:inline-block;background:var(--ink);color:#fff;font:700 20px/1 var(--body);padding:9px 14px;letter-spacing:.02em}
.frame-wrap{position:relative;display:flex;flex-direction:column;align-items:center}
.frame-wrap .pic.framed{border:14px solid var(--ink);border-radius:0;box-sizing:content-box}
.frame-wrap.f-phone .pic.framed{border-width:22px;border-radius:44px}
.frame-wrap .f-stand{display:block;width:30%;height:44px;background:var(--ink)}
.frame-wrap.f-phone .f-stand,.frame-wrap.f-strip .f-stand,.frame-wrap.f-spread .f-stand{display:none}
.frame-wrap.f-billboard .f-stand{width:70%;height:60px;background:linear-gradient(90deg,var(--ink) 0 6%,transparent 6% 94%,var(--ink) 94%)}
.frame-wrap.f-screen .f-stand{width:12%;height:36px}
.frame-wrap .f-pills{margin-top:22px;display:flex;gap:12px}
.mock-scene{z-index:1}.mock-scene svg{display:block}.mock-scene .f-pills{margin-top:26px;display:flex;gap:12px}
.frame-wrap .pic .plabel{display:none}
.pics.col:has(.frame-wrap){display:flex;align-items:center;justify-content:center;background:var(--tint)}
.pics.col .frame-wrap .pic{height:auto}
.mockup.own{background:transparent;color:var(--ink);outline:1.5px solid var(--ink);outline-offset:-1.5px}.mockup.own.flagged{color:#B03225;outline-color:#B03225}
.sb-col{gap:18px}.sb-col .sb-cell{width:100%}.sb-col .pic{border:1.5px solid var(--ink);border-radius:0}.sb-col .pic .plabel{display:none}
.sb-n{display:flex;align-items:center;gap:14px;margin-top:8px}.sb-note{font-size:20px;color:var(--muted);align-self:center}
.sb-n b{font:700 30px/1 var(--head)}.sb-n i{flex:1;height:1.5px;background:var(--ink)}
.sb-strip .pic .plabel{display:none}.sb-strip{align-items:start}.sb-strip .pic{aspect-ratio:auto;height:auto}.sb-cap{margin:8px 0 0;font-size:22px;line-height:1.3;color:var(--ink)}
.sb-foot{margin:18px 0 0;font-size:22px;line-height:1.3;color:var(--muted)}.pic-sb .sb-foot{position:absolute;left:112px;bottom:58px;max-width:980px;margin:0;font-size:20px}
.sb-pills{display:flex;gap:12px;right:112px;bottom:auto;top:560px;left:auto}
.ooh-row{left:112px;right:112px;bottom:70px;display:flex;justify-content:center;align-items:flex-end;gap:56px}
.ooh-cell{display:flex;flex-direction:column;align-items:stretch}.ooh-cell .pic.framed{box-sizing:border-box}
.ooh-name{margin:14px 0 0;text-align:center;font:700 26px/1.2 var(--head);color:var(--ink)}
.pic-ooh .sb-pills{top:440px}.pic-ooh .body{padding-bottom:600px}.pic-ooh .body.exec{grid-template-columns:5fr 6fr}
.sb-strip.sb2{grid-template-columns:repeat(var(--per),372px);justify-content:center;row-gap:22px}.sb-strip.sb2 .sb-cap{font-size:19px;line-height:1.25;margin-top:4px}
.pic-sb .body{padding-bottom:470px}
.pic-sb.pic-sb2 .body{padding-bottom:660px}.pic-sb2 .sb-pills{top:auto;bottom:30px}.pic-sb .body.exec{grid-template-columns:5fr 6fr}
"""

#: Picture styles: added to the stylesheet ONLY when a picture is drawn, so a deck with none keeps its exact bytes.
PIC_CSS = """
.pics{position:absolute;z-index:1}
.pics.side{right:112px;top:230px}
.pw560 header,.pw560 .body{margin-right:630px}.pw500 header,.pw500 .body{margin-right:570px}.pw460 header,.pw460 .body{margin-right:530px}.pw360 header,.pw360 .body{margin-right:430px}
.pics.strip{left:112px;right:112px;bottom:90px;display:grid;grid-template-columns:repeat(4,1fr);gap:28px}
.pic-strip .body{padding-bottom:300px}
.pic{position:relative;margin:0;overflow:hidden;border-radius:6px;background:var(--tint);aspect-ratio:16/9}
.pics.side .pic{aspect-ratio:auto}
.pic img{display:block;width:100%;height:100%;object-fit:cover}
.pic.flagged{outline:6px solid #c0392b;outline-offset:-6px}
.plabel{position:absolute;left:14px;bottom:14px;background:#1B2430;color:#fff;font:700 18px/1 var(--body);letter-spacing:.04em;padding:10px 16px;border-radius:4px}
.plabel.flagged{background:#B03225}
"""

CSS_LAYOUT = """
:root{--ink:#INK;--paper:#PAPER;--accent:#ACCENT;--accent-line:#ACCENTL;--accent-ink:#8A5A10;--muted:#MUTED;--tint:#TINT;--line:#LINE;--dark-text:#DARK;
--head:HEAD;--body:BODY;--ease:cubic-bezier(.2,.75,.25,1)}
*{box-sizing:border-box;margin:0;padding:0}
body{font-family:var(--body);-webkit-font-smoothing:antialiased}
.slide{position:absolute;inset:0;display:flex;flex-direction:column;padding:72px 112px 0;background:var(--paper);color:var(--ink);--s:1}
.slide.dark{background:var(--ink);color:var(--dark-text)}
.flags{position:absolute;top:22px;right:112px;display:flex;gap:28px;font:700 18px/1 var(--body);letter-spacing:.04em}
.flags .draft{color:var(--accent-ink)}.dark .flags .draft{color:var(--accent)}.flags .failed{color:#c0392b}
header{margin-bottom:calc(var(--s)*44px)}
.kicker{font:700 22px/1 var(--body);letter-spacing:.14em;text-transform:uppercase;color:var(--accent);margin-bottom:56px}
h1.title{font:700 calc(var(--s)*60px)/1.12 var(--head);letter-spacing:-.01em;max-width:1650px;text-wrap:balance}
.t-title h1.title{font-size:96px;margin-top:150px;max-width:1500px}
.t-real_question h1.title,.t-idea h1.title{font-size:84px;margin-top:70px;max-width:1550px}
.t-next_step h1.title{font-size:72px;margin-top:80px}
.t-territory h1.title,.t-execution h1.title{font-size:calc(var(--s)*56px)}
.body{flex:1;min-height:0;overflow:hidden;padding-bottom:12px}
.col{display:flex;flex-direction:column;gap:calc(var(--s)*26px);min-width:0}
.split{display:grid;gap:80px;align-items:start}
.slide{overflow-wrap:anywhere}.split>*,.body>*{min-width:0}
.split.chart{grid-template-columns:1.25fr 1fr}.split.side{grid-template-columns:1.55fr 1fr}.split.exec{grid-template-columns:.95fr 1fr;height:100%}
.split.exec>.col:last-child{height:100%}
footer{display:flex;gap:40px;align-items:center;height:72px;font:400 18px/1 var(--body);letter-spacing:.06em;color:var(--muted);text-transform:uppercase}
footer .src{margin-left:auto;text-transform:none;letter-spacing:0}footer .num{margin-left:auto}footer .src+.num{margin-left:0}
.dark footer{color:#a9b3bd}
.b-statement{font:400 calc(var(--s)*48px)/1.25 var(--head);max-width:1500px}
.b-quote{font:italic 400 calc(var(--s)*54px)/1.2 var(--head);color:var(--accent-ink);max-width:1400px}
.b-text{font-size:calc(var(--s)*36px);line-height:1.38}
.b-small{font-size:calc(var(--s)*26px);line-height:1.4;color:var(--muted)}.dark .b-small{color:#a9b3bd}
.b-callout{background:var(--tint);color:var(--ink);border-left:8px solid var(--accent-line);padding:calc(var(--s)*26px) 36px;font-size:calc(var(--s)*34px);line-height:1.35;border-radius:10px}
.b-card{background:var(--tint);color:var(--ink);padding:calc(var(--s)*28px) 36px;border-radius:12px}
.cap,.b-cap{font:700 calc(var(--s)*22px)/1.2 var(--body);letter-spacing:.1em;text-transform:uppercase;color:var(--muted);margin-bottom:10px}
.b-card p{font-size:calc(var(--s)*32px);line-height:1.38}
.b-bullets ul{list-style:none;display:flex;flex-direction:column;gap:calc(var(--s)*14px)}
.b-bullets li{position:relative;padding-left:40px;font-size:calc(var(--s)*34px);line-height:1.34}
.b-bullets li:before{content:"";position:absolute;left:4px;top:.55em;width:14px;height:14px;border-radius:50%;background:var(--accent)}
.human{outline:3px dashed var(--accent-line);outline-offset:8px;border-radius:6px}
.human:after{content:"needs a person";display:inline-block;margin-left:16px;font:700 16px/1 var(--body);letter-spacing:.08em;text-transform:uppercase;color:var(--accent-ink);vertical-align:middle}.dark .human:after,.dark .b-quote{color:var(--accent)}
.b-table{width:100%;border-collapse:collapse;font-size:calc(var(--s)*27px);line-height:1.3}
.b-table.small{font-size:calc(var(--s)*20px)}
.b-table th{background:var(--ink);color:var(--dark-text);text-align:left;font-weight:700;padding:14px 18px}
.b-table td{padding:12px 18px;border-bottom:1px solid var(--line);vertical-align:top}
.b-table tbody tr:nth-child(even) td{background:var(--tint)}
.b-kv{display:flex;flex-direction:column;gap:calc(var(--s)*22px)}
.b-kv>div{display:grid;grid-template-columns:240px 1fr;gap:28px}
.b-kv dt{font:700 calc(var(--s)*22px)/1.5 var(--body);letter-spacing:.08em;text-transform:uppercase;color:var(--muted)}
.b-kv dd{font-size:calc(var(--s)*30px);line-height:1.35}
.b-fromto{display:grid;grid-template-columns:1fr 110px 1fr;align-items:stretch;gap:20px}
.ft{padding:calc(var(--s)*28px) 36px;border-radius:12px;background:var(--tint);color:var(--ink)}
.ft p{font-size:calc(var(--s)*32px);line-height:1.34}.ft.to{background:var(--ink);color:var(--dark-text)}.ft.to .cap{color:var(--accent)}
.dark .ft.to{background:#2a3644}
.ft-arrow{display:grid;place-items:center}.ft-arrow svg{width:90px;fill:none;stroke:var(--accent-line);stroke-width:6;stroke-linecap:round;stroke-linejoin:round}
.ft-arrow path{stroke-dasharray:120;stroke-dashoffset:0}
.b-steps{display:grid;grid-template-columns:repeat(var(--n),1fr);gap:20px;position:relative}
.step{background:var(--tint);color:var(--ink);border-radius:12px;padding:calc(var(--s)*26px) 26px;border-top:6px solid var(--accent-line)}
.step .no{font:700 22px/1 var(--body);color:var(--accent-ink);margin-bottom:14px}
.step .lab{font:700 calc(var(--s)*27px)/1.2 var(--body);margin-bottom:12px}.step p{font-size:calc(var(--s)*27px);line-height:1.34}
.b-chart{display:flex;flex-direction:column;gap:calc(var(--s)*22px)}
.bar{display:grid;grid-template-columns:330px 1fr 110px;align-items:center;gap:22px}
.bar .lab{font-size:calc(var(--s)*26px);line-height:1.2;text-align:right}
.bar .track{height:calc(var(--s)*54px);background:var(--tint);border-radius:6px;overflow:hidden}
.bar i{display:block;height:100%;background:var(--accent-line);border-radius:6px;transform-origin:0 50%}
.bar .val{font:700 calc(var(--s)*34px)/1 var(--body);font-variant-numeric:tabular-nums}
.frame{background:var(--ink);color:var(--dark-text);border-radius:14px;padding:56px 52px;display:flex;flex-direction:column;gap:30px}
.dark .frame{background:#2a3644}
.sketch{min-height:600px;justify-content:center}.sketch p{font:400 44px/1.25 var(--head)}
.sketch .note{font:italic 20px/1 var(--body);color:var(--accent);margin-top:auto}
.copy{height:100%}.copy p{font:400 calc(var(--s)*38px)/1.3 var(--head)}
.copy .answer{margin-top:auto;font:700 calc(var(--s)*32px)/1.3 var(--body);color:var(--accent)}
.b-prompt{font:italic calc(var(--s)*22px)/1.4 var(--body);color:var(--muted)}
.internal{outline:2px dashed var(--muted);outline-offset:8px;color:var(--muted)!important;background:transparent!important;border:0!important}
.b-hero{display:flex;gap:72px;margin-bottom:calc(var(--s)*18px)}
.hero{display:flex;flex-direction:column;gap:8px;max-width:340px}
.hero .big{font:700 calc(var(--s)*150px)/.9 var(--head);font-variant-numeric:tabular-nums;letter-spacing:-.02em}
.hero span{font-size:calc(var(--s)*26px);line-height:1.25;color:var(--muted)}
.dark .hero span{color:#a9b3bd}
.b-hero~.bar{grid-template-columns:300px 1fr 96px}.b-hero~.bar .track{height:calc(var(--s)*34px)}.b-hero~.bar .val{font-size:calc(var(--s)*26px)}
.split.exec.framed{grid-template-columns:1fr 1fr}
.mock-wrap{height:100%;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:30px}
.mock-note{font:italic 18px/1 var(--body);color:#46505b}
.phone{position:relative;width:400px;height:720px;border-radius:56px;background:#0d1117;padding:16px;box-shadow:0 16px 32px rgba(27,36,48,.18)}
.phone .notch{position:absolute;top:26px;left:50%;width:110px;height:26px;margin-left:-55px;border-radius:14px;background:#0d1117;z-index:1}
.phone .screen{height:100%;border-radius:42px;background:linear-gradient(170deg,#241b36 0%,#5a3142 55%,#99503a 100%);color:#fbf4ec;
  display:flex;flex-direction:column;justify-content:flex-start;gap:22px;padding:60px 38px}
.phone .screen>:first-child{margin-top:auto}.phone .screen>:last-child{margin-bottom:auto}
.mock-wrap.plain .phone,.mock-wrap.plain .poster{width:auto;height:auto;border:0;border-radius:14px;box-shadow:none;padding:0;background:var(--ink)}.mock-wrap.plain .notch{display:none}.mock-wrap.plain .screen{height:auto;background:none;padding:56px 52px}.mock-wrap.plain .poster{padding:56px 52px;color:var(--dark-text)}.mock-wrap.plain .poster .line{font-size:34px!important}
.phone .screen p{font:400 34px/1.25 var(--head)}.phone .screen .answer{margin-top:40px;font:700 22px/1.35 var(--body);color:#ffd9a8}
.serp{width:100%;max-width:820px;background:#fff;border:1px solid var(--line);border-radius:18px;padding:30px;box-shadow:0 20px 50px rgba(27,36,48,.12);color:#1f1f1f}
.serp .q{display:flex;align-items:center;gap:16px;border:1px solid #dfe1e5;border-radius:40px;padding:16px 26px;font-size:28px;margin-bottom:28px}
.serp .q svg{width:28px;flex:none;fill:none;stroke:#5f6368;stroke-width:2.4;stroke-linecap:round}
.serp .ad{display:flex;flex-direction:column;gap:10px}.serp .sp{font:700 18px/1 var(--body);color:#1f1f1f}
.serp .ad p{font-size:26px;line-height:1.35;color:#4d5156}.serp .ad p.h{font-size:32px;color:#1a0dab}.serp .ad .lp{font-size:22px;color:#4d5156}
.audio{width:100%;max-width:820px;background:var(--ink);color:var(--dark-text);border-radius:18px;padding:40px 44px;display:flex;flex-direction:column;gap:20px}
.audio .wave{display:flex;align-items:center;gap:6px;height:90px}.audio .wave i{flex:1;background:var(--accent);border-radius:3px;opacity:.85}
.audio .time{display:flex;justify-content:space-between;font:600 18px/1 var(--body);color:#a9b3bd}
.audio .script p{font:italic 400 30px/1.35 var(--head)}.audio .answer{font:700 24px/1.35 var(--body);color:var(--accent)}
.poster{width:440px;height:660px;background:#f3ede4;border:14px solid #1b2430;border-radius:6px;padding:52px 40px;display:flex;flex-direction:column;justify-content:space-between;color:var(--ink)}
.poster .line{font:700 64px/1.05 var(--head)}.poster .answer{font:700 26px/1.3 var(--body);color:var(--accent-ink)}
.b-stats{display:grid;grid-template-columns:repeat(var(--n),1fr);gap:48px;margin:calc(var(--s)*10px) 0}
.stat{border-top:8px solid var(--accent-line);padding-top:22px;display:flex;flex-direction:column;gap:10px}
.stat .big{font:700 calc(var(--s)*104px)/1 var(--head);letter-spacing:-.02em}.stat span{font-size:calc(var(--s)*26px);line-height:1.3;color:var(--muted)}
.dark .stat span{color:#a9b3bd}
.brand-logo{margin-bottom:48px}.brand-logo svg{height:110px;width:auto;display:block}
"""

CSS_UI = """
html,body{height:100%;background:#0e1319;overflow:hidden}
#app{position:fixed;inset:0;display:grid;grid-template-columns:1fr;grid-template-rows:1fr}
#view{position:relative;overflow:hidden}
#stage{position:absolute;left:50%;top:50%;width:1920px;height:1080px;transform-origin:50% 50%}
.slide{opacity:0;visibility:hidden;pointer-events:none;transform:translateX(calc(var(--dir,1) * 60px));
  transition:opacity .55s var(--ease),transform .7s var(--ease),visibility 0s .7s}
.slide.cur{opacity:1;visibility:visible;pointer-events:auto;transform:none;transition:opacity .55s var(--ease),transform .7s var(--ease)}
.slide.past{transform:translateX(calc(var(--dir,1) * -60px))}
/* motion: everything in .rv / .w waits, then plays when its slide is .on */
.rv,.w{opacity:0}.w{display:inline-block}
.on .rv,.on .w{animation:rise .75s var(--ease) both;animation-delay:var(--d)}
.on .bar.rv i{animation:grow 1.1s var(--ease) both;animation-delay:calc(var(--d) + 120ms)}
.on .ft-arrow.rv path{animation:draw .8s var(--ease) both;animation-delay:calc(var(--d) + 100ms)}
.on .b-quote.rv{animation-name:quote}
.on .w{animation-name:word;animation-duration:.6s}
.on .done,.on .done .w,.on .done i,.on .done path{animation:none;opacity:1}
.on .held,.on .held .w,.on .held i,.on .held path{animation:none!important;opacity:0}
@keyframes rise{from{opacity:0;transform:translateY(26px)}to{opacity:1;transform:none}}
@keyframes word{from{opacity:0;transform:translateY(.45em)}to{opacity:1;transform:none}}
@keyframes quote{from{opacity:0;transform:scale(.96);filter:blur(6px)}to{opacity:1;transform:none;filter:none}}
@keyframes grow{from{transform:scaleX(0)}to{transform:scaleX(1)}}
@keyframes draw{from{stroke-dashoffset:120}to{stroke-dashoffset:0}}
.still .rv,.still .w,.calm .rv,.calm .w,.motion-off .rv,.motion-off .w{opacity:1!important;animation:none!important}
#bar{position:absolute;left:0;top:0;height:5px;background:var(--accent-line);transition:width .5s var(--ease);z-index:3}
#ui{position:absolute;right:22px;bottom:18px;display:flex;gap:6px;align-items:center;z-index:4;opacity:0;transition:opacity .3s;
  background:rgba(14,19,25,.82);border-radius:999px;padding:6px 10px;color:#fff;font:600 14px/1 var(--body)}
#app.mouse #ui{opacity:1}
#ui button{all:unset;cursor:pointer;padding:8px 12px;border-radius:999px}#ui button:hover,#ui button.on{background:rgba(255,255,255,.16)}
#count{padding:0 8px;font-variant-numeric:tabular-nums}
#side{display:none}
.presenter #app{grid-template-columns:1.7fr 1fr;gap:20px;padding:20px;background:#0e1319}
.presenter #side{display:grid;grid-template-rows:auto 1fr auto;gap:16px;color:#e9edf1;min-height:0}
#nextbox{position:relative;height:0;padding-bottom:56.25%;overflow:hidden;border-radius:8px;background:#000}
#nextbox .slide{transform-origin:0 0;opacity:1;visibility:visible;transition:none}
#nextbox .slide,.thumb .slide{inset:auto;left:0;top:0;width:1920px;height:1080px}
#notes{overflow:auto;white-space:pre-wrap;font:17px/1.5 var(--body);background:#17202a;border-radius:8px;padding:18px 20px}
#clock{display:flex;justify-content:space-between;font:600 20px/1 var(--body);font-variant-numeric:tabular-nums}
.label{font:700 12px/1 var(--body);letter-spacing:.12em;text-transform:uppercase;color:#8d99a6;margin-bottom:8px}
#ov{display:none;position:absolute;inset:0;overflow:auto;background:#0e1319;z-index:5;padding:30px;grid-template-columns:repeat(auto-fill,minmax(300px,1fr));gap:22px}
.overview #ov{display:grid}
.ov-head{grid-column:1/-1;color:#a9b3bd;font:700 13px/1 var(--body);letter-spacing:.12em;text-transform:uppercase;padding-top:14px;border-top:1px solid #2a3644}
.thumb{position:relative;height:0;padding-bottom:56.25%;overflow:hidden;border-radius:6px;cursor:pointer;outline:3px solid transparent}
.thumb:hover,.thumb.cur{outline-color:var(--accent-line)}
.thumb .slide{transform-origin:0 0;opacity:1;visibility:visible;transition:none}
.thumb .n{position:absolute;left:8px;bottom:6px;font:700 13px/1 var(--body);color:var(--accent);z-index:2}
.audience #ui,.audience #bar{display:none}
@media (prefers-reduced-motion:reduce){.rv,.w{opacity:1!important;animation:none!important}.slide{transition:opacity .2s}}
@media print{@page{size:1920px 1080px;margin:0}html,body{overflow:visible;background:#fff}
  #app{position:static;display:block}#view{overflow:visible}#ui,#bar,#side,#ov{display:none!important}
  #stage{position:static;transform:none!important;width:1920px;height:auto}
  .slide{position:relative;width:1920px;height:1080px;opacity:1;visibility:visible;transform:none;page-break-after:always;break-after:page}
  .rv,.w{opacity:1!important;animation:none!important}}
"""

JS = r"""
(()=>{
const app=document.getElementById('app'),stage=document.getElementById('stage'),view=document.getElementById('view');
const S=[...stage.querySelectorAll('.slide')],N=S.length,meta=JSON.parse(document.getElementById('deck-meta').textContent);
const M=(k=>k<0?N:k)(S.findIndex(s=>s.hasAttribute('data-cut'))),D=M<N&&S[M].classList.contains('t-appendix')?1:0;   // the presented story is S[0..M) (validate.presented); the rest is for questions, D: led by its divider
let back=null;
const label=n=>n<M?`${n+1} / ${M}`:n===M&&D?'Appendix':`Appendix ${n-M+1-D} / ${N-M-D}`;
const qs=new URLSearchParams(location.search);let i=0,f=0,build=qs.get('build')==='step',peer=null,quiet=false;
const reduce=matchMedia('(prefers-reduced-motion: reduce)').matches||qs.get('motion')==='off';   // deck-looks: ?motion=off is the off switch
if(qs.get('motion')==='off')document.body.classList.add('motion-off');
if(qs.has('audience'))document.body.classList.add('audience');
function scale(box,el){const r=box.getBoundingClientRect(),k=Math.min(r.width/1920,r.height/1080);
  el.style.transform=box===view?`translate(-50%,-50%) scale(${k})`:`scale(${r.width/1920})`;}
const FIT=[1.16,1.08,1,.93,.86,.8,.74,.7];   // the type scale's ladder; .7 is the floor (render_web.FIT_FLOOR): under it a slide is marked, not shrunk
function fit(s){const b=s.querySelector('.body');if(!b)return;const was=s.style.visibility;s.style.visibility='hidden';s.style.opacity='0';
  const inside=()=>{const r=b.getBoundingClientRect(),pb=parseFloat(getComputedStyle(b).paddingBottom)||0;   // content never above the body, nor below its padding (a frame's ground is reserved there)
    return [...b.children].every(c=>{const q=c.getBoundingClientRect();return q.top>=r.top-2&&q.bottom<=r.bottom-pb+2;});};
  let ok=false;for(const k of FIT){s.style.setProperty('--s',k);if(b.scrollHeight<=b.clientHeight+2&&b.scrollWidth<=b.clientWidth+2&&inside()){ok=true;break;}}
  if(ok){s.removeAttribute('data-fit');s.classList.remove('overfull');}else{s.dataset.fit='over';s.classList.add('overfull');}   // never under the floor, never clipped silently: the slide is marked [data-fit=over] for a print host to collect
  mocks(s);s.style.visibility=was;s.style.opacity='';}
function mocks(s){ // package 49: a mock-up's copy never runs out of its phone or poster: smaller to 24 px, then plain copy (never clipped)
  s.querySelectorAll('.phone .screen,.poster').forEach(sc=>{const ps=[...sc.querySelectorAll('p:not(.answer)')];const over=()=>sc.scrollHeight>sc.clientHeight+2;
    let px=ps.length?parseFloat(getComputedStyle(ps[0]).fontSize):24;while(over()&&px>24){px=Math.max(24,px-2);ps.forEach(p=>p.style.fontSize=px+'px');}
    if(over())sc.closest('.mock-wrap').classList.add('plain');});}
function count(el,delay){const v=parseFloat(el.dataset.v),sfx=el.dataset.sfx||'',dec=(el.dataset.v.split('.')[1]||'').length;
  if(reduce||isNaN(v))return;const t0=performance.now()+delay+120,dur=1100;el.textContent=(0).toFixed(dec)+sfx;
  const tick=now=>{const p=Math.min(1,Math.max(0,(now-t0)/dur)),e=1-Math.pow(1-p,3);el.textContent=(v*e).toFixed(dec)+sfx;if(p<1)requestAnimationFrame(tick);};
  requestAnimationFrame(tick);}
function steps(s){return +s.dataset.steps||0}
const parts=el=>el.classList.contains('ws')?[...el.querySelectorAll('.w')]:[el];
const stepEls=(s,k)=>[...s.querySelectorAll(`[data-f="${k}"]`)];
function play(els,rel){ // start these elements' reveal; rel: delays relative to the first of them
  const ps=els.flatMap(parts),base=rel?Math.min(...ps.map(x=>+x.dataset.d)):0;
  ps.forEach(x=>x.style.setProperty('--d',(+x.dataset.d-base)+'ms'));
  els.forEach(el=>el.querySelectorAll('.val[data-v]').forEach(v=>count(v,+el.dataset.d-base)));}
function enter(s,dir,upto){ // forward: play steps <= upto; backward: show them built, no replay
  s.classList.remove('on','still');s.querySelectorAll('.done,.held').forEach(x=>x.classList.remove('done','held'));
  void s.offsetWidth;s.classList.add('on');const all=[...s.querySelectorAll('[data-f]')];
  all.forEach(el=>{if(build&&+el.dataset.f>upto)el.classList.add('held')});
  const vis=all.filter(el=>!el.classList.contains('held'));
  if(dir<0)vis.forEach(el=>el.classList.add('done'));else play(vis,false);}
function reveal(s,k){const els=stepEls(s,k);els.forEach(el=>el.classList.remove('held','done'));play(els,true);}
function conceal(s,k){stepEls(s,k).forEach(el=>{el.classList.add('held');el.classList.remove('done')});}
function go(n,ff,dir){n=Math.max(0,Math.min(N-1,n));dir=dir||(n>=i?1:-1);
  S.forEach((s,k)=>{s.style.setProperty('--dir',dir);s.classList.toggle('cur',k===n);s.classList.toggle('past',k<n);if(k!==n)s.classList.remove('on')});
  i=n;f=build?Math.min(ff==null?0:ff,steps(S[n])):steps(S[n]);enter(S[n],dir,f);sync();}
function apply(n,ff){ // a remote position: step within the slide when possible
  if(n===i&&build){while(f<ff){f++;reveal(S[i],f)}while(f>ff){conceal(S[i],f);f--}sync();}
  else go(n,ff,n>=i?1:-1);}
function next(){const s=S[i];if(build&&f<steps(s)){f++;reveal(s,f);sync();}else if(i<N-1&&i!==M-1)go(i+1,0,1);}   // the story ends at M; A opens the appendix
function prev(){const s=S[i];if(build&&f>0){conceal(s,f);f--;sync();}else if(i>0)go(i-1,steps(S[i-1]),-1);}
function sync(){document.getElementById('bar').style.width=(i<M?(i+1)/M*100:100)+'%';document.getElementById('count').textContent=label(i);
  history.replaceState(null,'',location.pathname+location.search+'#'+(i+1));
  document.getElementById('btn-build').classList.toggle('on',build);
  if(document.body.classList.contains('presenter'))side();
  if(peer&&!quiet){try{peer.postMessage({napkinDeck:1,i,f,build},'*')}catch(e){}}
  if(qs.has('audience')&&window.opener&&!quiet){try{window.opener.postMessage({napkinDeck:1,i,f,build},'*')}catch(e){}}}
function clone(n,box){box.innerHTML='';if(n>=N||n===M){box.innerHTML=`<div style="color:#8d99a6;font:600 18px/1 sans-serif;padding:20px">${n===M?'End of the presentation (A: appendix)':'End of deck'}</div>`;return;}
  const c=S[n].cloneNode(true);c.classList.add('still');c.classList.remove('cur','past','on');box.appendChild(c);scale(box,c);}
let t0=null;
function side(){clone(i+1,document.getElementById('nextbox'));document.getElementById('notes').textContent=meta[i].notes;
  document.getElementById('where').textContent=`${label(i)}${build?` · step ${f}/${steps(S[i])}`:''} · ${meta[i].section}`;}
setInterval(()=>{if(!t0)return;const s=Math.floor((Date.now()-t0)/1000);document.getElementById('timer').textContent=`${String(Math.floor(s/60)).padStart(2,'0')}:${String(s%60).padStart(2,'0')}`},500);
function presenter(){if(qs.has('audience'))return;if(window.name==='napkin-audience')window.name='';   // never open the audience into this tab
  document.body.classList.add('presenter');t0=t0||Date.now();
  peer=window.open(location.pathname+'?audience'+(build?'&build=step':'')+'#'+(i+1),'napkin-audience');layout();side();setTimeout(sync,600);}
function overview(){const ov=document.getElementById('ov');document.body.classList.toggle('overview');if(!document.body.classList.contains('overview'))return;
  ov.innerHTML='';S.forEach((s,k)=>{if(k===M){const h=document.createElement('div');h.className='ov-head';h.textContent='Appendix: for questions, not presented';ov.appendChild(h);}
    const t=document.createElement('div');t.className='thumb'+(k===i?' cur':'');t.innerHTML=`<span class="n">${k<M?k+1:k===M&&D?'A':'A'+(k-M+1-D)}</span>`;
    ov.appendChild(t);const c=s.cloneNode(true);c.classList.add('still');c.classList.remove('cur','past','on');t.appendChild(c);scale(t,c);
    t.onclick=()=>{document.body.classList.remove('overview');go(k)};});
  ov.querySelector('.cur')?.scrollIntoView({block:'center'});}
function layout(){scale(view,stage);if(document.body.classList.contains('presenter'))side();}
addEventListener('message',e=>{const d=e.data;if(!d||!d.napkinDeck)return;
  if(e.source!==peer&&e.source!==window.opener)return;   // only the paired presenter or audience window
  quiet=true;
  if(build!==d.build){build=d.build;go(d.i,d.f);}else apply(d.i,d.f);quiet=false;});
addEventListener('keydown',e=>{if(e.metaKey||e.ctrlKey||e.altKey)return;const k=e.key;
  if(['ArrowRight','ArrowDown',' ','PageDown','Enter'].includes(k)){e.preventDefault();next();}
  else if(['ArrowLeft','ArrowUp','PageUp','Backspace'].includes(k)){e.preventDefault();prev();}
  else if(k==='Home')go(0);else if(k==='End')go(i<M?M-1:N-1);
  else if((k==='a'||k==='A')&&M<N){if(i<M){back=i;go(M,null,1);}else go(back??M-1,null,-1);}
  else if(k==='b'||k==='B'){build=!build;go(i,build?0:null);}
  else if(k==='o'||k==='O')overview();else if(k==='Escape')document.body.classList.remove('overview');
  else if(k==='n'||k==='N'){if(document.body.classList.contains('presenter'))document.body.classList.remove('presenter');else{document.body.classList.add('presenter');t0=t0||Date.now();}layout();}
  else if(k==='p'||k==='P')presenter();
  else if(k==='f'||k==='F'){document.fullscreenElement?document.exitFullscreen():document.documentElement.requestFullscreen?.();}});
let tx=null;view.addEventListener('touchstart',e=>{tx=e.touches[0].clientX},{passive:true});
view.addEventListener('touchend',e=>{if(tx==null)return;const dx=e.changedTouches[0].clientX-tx;if(Math.abs(dx)>40)(dx<0?next:prev)();tx=null;});
view.addEventListener('click',e=>{if(e.target.closest('a,button')||String(getSelection()))return;(e.clientX>innerWidth*0.25?next:prev)();});
let hide;addEventListener('mousemove',()=>{app.classList.add('mouse');clearTimeout(hide);hide=setTimeout(()=>app.classList.remove('mouse'),1800)});
document.getElementById('btn-prev').onclick=prev;document.getElementById('btn-next').onclick=next;
document.getElementById('btn-ov').onclick=overview;document.getElementById('btn-build').onclick=()=>{build=!build;go(i,build?0:null)};
document.getElementById('btn-pres').onclick=presenter;
addEventListener('resize',layout);
addEventListener('hashchange',()=>{const n=(parseInt(location.hash.slice(1))||1)-1;if(n!==i){document.body.classList.remove('overview');go(n,build?0:null);}});
const start=()=>{S.forEach(fit);layout();go((parseInt(location.hash.slice(1))||1)-1,build?0:null);};
document.fonts&&document.fonts.ready?document.fonts.ready.then(start):start();
addEventListener('beforeprint',()=>S.forEach(s=>s.classList.add('still')));addEventListener('afterprint',()=>S.forEach(s=>s.classList.remove('still')));
})();
"""


#: deck-carry: a slide left with its title alone (big_statement, no body) sets the title large beside the accent bar; in the page only when one is.
TITLE_ONLY_CSS = """
.slide.title-only .body{min-height:0}
.slide.title-only h1.title{font-size:104px !important;line-height:1.02;margin-top:150px;max-width:1500px;border-left:18px solid var(--accent);padding-left:48px}
"""


#: The look of deck-layout-library on the web: a stamped title size per layout (``--tpt``, px = pt x 2 on the 1920 canvas, not scaled with the body),
#: body, small and lead text held to 48 characters a line, and the new layout ids sharing the column composition until each has its own grid.
LOOK_CSS = """
.slide[style*="--tpt"] h1.title{font-size:var(--tpt) !important}
.slide .body p,.slide .body li,.slide .body blockquote{max-inline-size:48ch}
.l-close .body,.l-big_statement .body,.l-quote_full .body{max-width:1200px}
.l-text_columns .col,.l-cards_split .col{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:56px}
"""


#: deck-look on the web (spec.LOOK_V3): the sans pair, the section band, 0.75 pt hairlines (1.5 px on the 1920 canvas) instead of the
#: accent edge stripes and tick, figures in ink. The fonts load from the machine, else from ``fonts/`` beside the page, else Arial.
LOOK_V3_FONTS = "'Archivo', Arial, 'Helvetica Neue', sans-serif"
LOOK_V3_BODY = "'Source Sans 3', Arial, 'Helvetica Neue', sans-serif"


_FONT_FILES = {"FONT_ARCHIVO": "Archivo/Archivo[wdth,wght].ttf", "FONT_SOURCE_SANS": "SourceSans3/SourceSans3[wght].ttf"}
_FONT_DATA: dict = {}


def _font_css(css: str) -> str:
    """The OFL faces inline (data: URLs): the host prints the PDF from deck.html sent as text (clan.exportDoc), where a fonts/ folder
    beside the page is never there, so the UAT 5-tool run's PDF came out in DejaVu. Read once per process."""
    if "FONT_" not in css:
        return css
    import base64
    for key, rel in _FONT_FILES.items():
        if key not in _FONT_DATA:
            raw = (Path(__file__).resolve().parent / "fonts" / rel).read_bytes()
            _FONT_DATA[key] = "data:font/ttf;base64," + base64.b64encode(raw).decode("ascii")
        css = css.replace(key, _FONT_DATA[key])
    return css
LOOK_V3_CSS = """
@font-face{font-family:'Archivo';font-weight:100 900;font-stretch:62% 125%;src:local('Archivo'),url(FONT_ARCHIVO) format('truetype')}
@font-face{font-family:'Source Sans 3';font-weight:200 900;src:local('Source Sans 3'),url(FONT_SOURCE_SANS) format('truetype')}
.band{border-top:1.5px solid var(--ink);border-bottom:1.5px solid var(--ink);padding:12px 0 10px;margin:-12px 0 36px;font:700 24px/1.2 var(--head)}
.band.empty{height:16px;padding:0}
.dark .band{border-color:var(--dark-text)}
.kicker{display:none}
.b-callout{border-left:0;border-top:1.5px solid var(--ink);border-radius:0}
.b-quote{color:var(--ink)}.dark .b-quote{color:var(--dark-text)}
.step{border-top:1.5px solid var(--ink);border-radius:0}.step .no{color:var(--ink)}
.stat{border-top:1.5px solid var(--ink)}
.b-bullets li:before{background:var(--ink)}.dark .b-bullets li:before{background:var(--dark-text)}
.ft.to{background:var(--tint);color:var(--ink);border-top:1.5px solid var(--ink)}.dark .ft.to{background:#2a3644;color:var(--dark-text)}.ft.to .cap{color:var(--muted)}
.frame{border-radius:0;border-top:1.5px solid var(--dark-text)}
.pic,.b-card,.ft{border-radius:0}
"""


_FAMILY_OK = re.compile(r"[A-Za-z0-9][A-Za-z0-9 \-]*")
_GENERIC = {"serif", "sans-serif", "monospace", "cursive", "fantasy", "system-ui"}


def _with_fallback(given: str, ours: str) -> str:
    """A brand's font (a name like ``Georgia``, or a stack) followed by the faces the page carries inline. The PDF is printed on a machine
    that may not have the brand's face, and a stack that ends there falls to the renderer's default (DejaVu); ending in the embedded
    Archivo / Source Sans 3 keeps the title a sans we ship. Each family is checked: letters, digits, spaces and hyphens only (quotes
    only as wrappers), anything else is dropped, so a brand value cannot break out of ``font-family``. A name with a space is quoted.
    Families are compared whole, so ``Archivo Narrow`` is not ``Archivo``; a stack already naming our first face is left as it is."""
    kept = []
    for part in str(given or "").split(","):
        name = part.strip()
        if len(name) >= 2 and name[0] == name[-1] and name[0] in "'\"":
            name = name[1:-1].strip()
        if not name or not _FAMILY_OK.fullmatch(name):
            continue
        kept.append(name.lower() if name.lower() in _GENERIC else f"'{name}'" if " " in name else name)
    if not kept:
        return ours
    first = ours.split(",")[0].strip().strip("'\"").lower()
    if first in {k.strip("'").lower() for k in kept}:
        return ", ".join(kept)
    return ", ".join(kept) + ", " + ours
#: finish fixes: evidence lines (small blocks) at 14 pt (28 px on the 2 px-per-point stage), as the pptx sets them.
FINISH_CSS = """
.b-small{font-size:calc(var(--s)*28px)}.lead.small{font-size:28px}
"""


def theme_css(css: str | None = None, head: str | None = None, body: str | None = None, colors: dict | None = None, look: bool = True) -> str:
    """A stylesheet with the deck theme filled in (default: the whole web deck's); ``colors``: a brand's
    overrides by THEME key (accent_ink too). Under ``spec.LOOK_V3`` the default fonts are the sans pair and the band CSS is added."""
    v3 = bool(spec.LOOK_V3) and css is None
    head = _with_fallback(head, LOOK_V3_FONTS) if (head and v3) else head or (LOOK_V3_FONTS if v3 else HEAD_FONT)
    body = _with_fallback(body, LOOK_V3_BODY) if (body and v3) else body or (LOOK_V3_BODY if v3 else BODY_FONT)
    css = _font_css((css or CSS_LAYOUT + (LOOK_CSS if (spec.LOOK_V2 and look) else "") + CSS_UI + (LOOK_V3_CSS + LOOK_V3_LAYOUT_CSS if v3 else "")
                     + (FINISH_CSS if spec.FINISH else "")).replace("HEAD", head).replace("BODY", body))
    T = {**THEME, **{k: v.lstrip("#") for k, v in (colors or {}).items()}}
    if T.get("panel"):   # a brand may name the card fill by its Theme field as well as by the legacy key
        T["tint"] = T["panel"]
    css = css.replace("#ACCENTL", "#" + (T.get("accent_line") or T["accent"]))
    if T.get("accent_ink"):
        css = css.replace("--accent-ink:#8A5A10", "--accent-ink:#" + T["accent_ink"])
    for k, v in (("INK", "ink"), ("PAPER", "paper"), ("ACCENT", "accent"), ("MUTED", "muted"), ("TINT", "tint"),
                 ("LINE", "line"), ("DARK", "dark_text")):
        css = css.replace("#" + k, "#" + T[v])
    return css


def size_css(cv) -> str:
    """deck-slide-size: the stage at 4:3 and A4 (2 px per pt: 1440 x 1080, 1684 x 1191), emitted only then, so a 16:9 deck.html keeps its bytes.
    The slide's paddings are physical px and stay; the flex layout reflows the width. The picture column and the bleed take the canvas map
    (theme.Canvas), and the print page is the canvas: px at 4:3, true A4 (297 x 210 mm, the stage zoomed to the page) on A4."""
    if cv is None or cv.identity:
        return ""
    W, H = cv.px
    px = lambda inch: round(inch * 144)   # noqa: E731
    col = max(360, px(cv.w_in - cv.x(13.333 - 5.0)))   # render_pptx.PIC_COL (5 in) through the map
    bleed = px(cv.y(6.85))
    page = ("@page{size:297mm 210mm;margin:0}" if cv.name == "a4" else f"@page{{size:{W}px {H}px;margin:0}}")
    zoom = f";zoom:{297 / 25.4 * 96 / W:.4f}" if cv.name == "a4" else ""
    stage_w = "297mm" if cv.name == "a4" else f"{W}px"   # A4: the stage is the page's width, never the unzoomed slide's, or Chrome shrinks every page to fit it (UAT: slides on two-thirds of the page)
    side = ""
    for w in sorted({*PIC_SIDE.values(), 460, 560}, reverse=True):   # the side pictures and frames (pw<w> classes) narrow by k, never under 360 px
        z = max(cv.k, 360 / w)
        side += f".pw{w} .pics.side{{zoom:{z:.4f}}}.pw{w} header,.pw{w} .body{{margin-right:{round(w * z) + 70}px}}"
    return (f"\n#stage{{width:{W}px;height:{H}px}}#nextbox .slide,.thumb .slide{{width:{W}px;height:{H}px}}{side}"
            f"#nextbox,.thumb{{padding-bottom:{H / W * 100:.3f}%}}"
            f".pics.col{{width:{col}px}}.pic-col-left{{padding-left:{col + 94}px}}.pic-col-right{{padding-right:{col + 94}px}}.pic-col-right .flags{{right:{col + 94}px}}"
            f".pics.bleed{{width:{W}px;height:{bleed}px}}"
            f"@media print{{{page}#stage{{width:{stage_w}}}.slide{{width:{W}px;height:{H}px{zoom}}}}}\n")


def size_js(js: str, cv) -> str:
    """The deck's JS with the stage size the scale() function divides by (unchanged at 16:9)."""
    if cv is None or cv.identity:
        return js
    W, H = cv.px
    return js.replace("r.width/1920,r.height/1080", f"r.width/{W},r.height/{H}").replace("scale(${r.width/1920})", f"scale(${{r.width/{W}}})")


def _brand_css(meta: dict) -> dict:
    """theme_css arguments from a brand (meta.brand: colors, head and body font stacks)."""
    b = meta.get("brand") or {}
    return {k: v for k, v in (("head", b.get("head")), ("body", b.get("body")), ("colors", b.get("colors"))) if v}


#: The web fit()'s floor (the JS FIT ladder's last rung): a slide whose words do not fit at it is marked ``data-fit="over"`` in the browser
#: (measured there), never shrunk further and never clipped silently.
FIT_FLOOR = 0.7


def fit_marks(deck: dict) -> list:
    """The slides whose words do not fit by the build's own pure-Python estimate (the layout plan's no_fit rung, pitch_ready.no_fit):
    ``[{slide, n, estimated: True}]``. The browser measures the same in fit() and marks the slide; no Chromium runs here."""
    return [{"slide": sid, "n": deck["order"].index(sid) + 1, "estimated": True} for sid in pitch_ready.no_fit(deck)]


@numfmt.keeps_person_words
def render(deck, inp, out: Path, findings: list | None = None, pictures: dict | None = None, placed: set | None = None, look: bool = True,
           icons: dict | None = None, clean: bool = False, marks: list | None = None) -> Path:
    """Write the deck as one self-contained HTML file at ``out`` (pictures, when given, inline as data URIs). ``icons``: the icons the
    pptx drew (deck-graphics), drawn here as inline SVG at the same items; None or empty draws none and changes nothing. ``marks``, when
    given, is extended with ``fit_marks``: the slides the browser is expected to mark as over-full (an estimate)."""
    if marks is not None:
        marks.extend(fit_marks(deck))
    views = slide_views(deck, inp, findings, Path(out).parent, pictures, placed=placed, icons=icons, clean=clean)
    m = deck["meta"]
    shown = set(pitch_ready.presented(deck))   # the one presented cut (validate.presented): the first slide past it opens the part for questions
    cut = next((v["id"] for v in views if v["id"] not in shown), None)
    cv = themes.canvas_of(deck)   # deck-slide-size: the stage at the deck's size (16:9: nothing added)
    slides = "\n".join(
        f'<section class="slide t-{v["type"]}{" dark" if v["dark"] else ""}{" " + v["cls"] if v["cls"] else ""}{" calm" if v.get("calm") else ""}{" l-" + v["layout"] if (spec.LOOK_V2 and v["layout"]) else ""}" id="{v["id"]}" data-steps="{v["steps"]}"{" data-layout=" + chr(34) + v["layout"] + chr(34) if (spec.LOOK_V2 and v["layout"]) else ""}{v["tpt"]}{" data-cut" if v["id"] == cut else ""} '
        f'aria-label="Slide {v["n"]}: {_a(v["title"])}">{v["html"]}</section>' for v in views)
    meta = json.dumps([{"id": v["id"], "section": v["section"], "notes": v["notes"]} for v in views], ensure_ascii=False)
    page = f"""<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>{_a(spec.client_and(m["client"], m["project"]))}</title>
<meta name="generator" content="Napkin Deck Maker (render_web)"><link rel="icon" href="data:,">
<style>{theme_css(**_brand_css(m), look=look)}{pic_css(slides) if any(v["cls"] for v in views) else ""}{TITLE_ONLY_CSS if any("title-only" in (v["cls"] or "") for v in views) else ""}{graphics_css(slides)}{size_css(cv)}</style></head>
<body><div id="app"><div id="view"><div id="bar"></div><div id="stage">
{slides}
</div><div id="ov"></div>
<div id="ui"><button id="btn-prev" title="Previous (←)">←</button><span id="count"></span><button id="btn-next" title="Next (→)">→</button>
<button id="btn-build" title="Build mode: reveal block by block (B)">Build</button><button id="btn-ov" title="Overview (O)">Overview</button>
<button id="btn-pres" title="Presenter view and audience window (P)">Present</button></div></div>
<aside id="side"><div><div class="label">Next</div><div id="nextbox"></div></div>
<div style="display:flex;flex-direction:column;min-height:0"><div class="label">Notes and evidence</div><div id="notes"></div></div>
<div id="clock"><span id="where"></span><span id="timer">00:00</span></div></aside></div>
<script type="application/json" id="deck-meta">{meta.replace("</", "<\\/")}</script>
<script>{size_js(JS, cv)}</script></body></html>
"""
    out.write_text(page, encoding="utf-8")
    if spec.LOOK_V3:   # the fonts folder beside the page (OFL, vendored): the page reads them when the machine has none
        import shutil
        shutil.copytree(Path(__file__).resolve().parent / "fonts", Path(out).parent / "fonts", dirs_exist_ok=True,
                        ignore=shutil.ignore_patterns("*.py", "widths.json", "__pycache__"))
    return out
