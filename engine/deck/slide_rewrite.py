"""Write it again: one line of a built slide written again by Claude, at the person's ask (package 65, editable slides).

The person clicks a line on the big slide (its ``data-part`` id: ``s04.title``, ``s04.b2``, ``s04.b2.i3``) and asks for it to be written
again, with a note if they like. The page records the ask in the document as ``review.rewrites`` ``[{id, part, before, refs, slide, note?,
by, at}]``; the middleware hands the whole ``review`` to the engine with the next build, and the server acts on each ask here, once,
before the segment runs, the way ``gate_edit.act`` acts on a retry or an own idea:

* only that line is written again, by Claude (ADR 0006) through ``brief_llm``; nothing else on the slide is touched;
* the new words must keep every figure of the old line and add none (``refs.numbers_in``), else the ask is refused in words and the
  line stays as it was. The line's refs are carried over unchanged: the model never sees or writes them;
* a recorded run cannot write a line again (live only), and says so;
* each ask is recorded in ``<stages>/line_rewrites.json`` with its status and message (``view`` gives them to the page as
  ``run.human.rewrites``). A done ask becomes a ``rewrite`` entry of ``review.edits`` ``{id, part, op: rewrite, before, after,
  base_sha, note, by, at}``: the page appends it to the document, and ``entries`` hands it to this build until the page has.

The ledger's ``usage.usd`` is what the calls spent, so the run's cost cap counts it (run_state.spent reads every stage file).
No model is called in the tests: they pass their own ``call``. The fixtures in the tests are invented.
"""
from __future__ import annotations

import json
import re
import time
from pathlib import Path

from .refs import NUM, numbers_in
from .storyline_edit import EditRefused, clean_title, who

__all__ = ["LEDGER", "EditRefused", "act", "check_request", "directions_in", "entries", "figures_in", "guard", "view"]

LEDGER = "line_rewrites.json"
#: The longest line the page sends to be written again, and the longest note with it.
TEXT_MAX = 600
NOTE_MAX = 600
#: Claude, as the copy stage writes (stages.MODELS['e']): a line is a small, mechanical job.
MODEL = "claude-sonnet-5-5"
PART = re.compile(r"s\d{2,3}\.(?:title|b\d{1,3}(?:\.i\d{1,3})?)")
_ID = re.compile(r"[A-Za-z0-9_.:-]{1,80}")

SYSTEM = (
    "You rewrite ONE line of a slide in an agency pitch deck, at a planner's request. The line is data inside <line>; the planner's note "
    "(if any) is inside <note>; the slide's headline, for context only, is inside <slide>.\n"
    "Rules, in order:\n"
    "1. Keep every figure, number, percentage, year and amount of the line exactly as written. Add no figure the line does not have.\n"
    "2. Add no fact, name, claim, source or promise the line does not already make. Say the same thing, better.\n"
    "3. Follow the note wherever it does not break rule 1 or 2.\n"
    "4. One line, about as long as the old one or shorter; plain words a client reads; no placeholder words.\n"
    "Return one JSON object only: {\"line\": \"<the new line>\"}.")


_CUR_BEFORE = re.compile(r"(US\$|[£$€¥]|\b(?:GBP|USD|EUR)\s?)\s?$")
_SCALE = re.compile(r"\s?(thousand|million|billion|trillion)\b|(k|m|mn|bn|b|tn)\b", re.I)
_UNIT = re.compile(r"\s?(?:(%)|(per\s?cent|percent|pct)\b|(percentage\s+points?|points?|pts?|pp)\b|(x|times)\b)", re.I)
_CUR_AFTER = re.compile(r"\s?(pounds?|sterling|dollars?|euros?|GBP|USD|EUR)\b", re.I)
_CURRENCY = {"£": "GBP", "$": "USD", "us$": "USD", "€": "EUR", "¥": "JPY", "gbp": "GBP", "usd": "USD", "eur": "EUR", "pound": "GBP",
             "pounds": "GBP", "sterling": "GBP", "dollar": "USD", "dollars": "USD", "euro": "EUR", "euros": "EUR"}
_SCALES = {"thousand": "k", "k": "k", "million": "m", "m": "m", "mn": "m", "billion": "bn", "b": "bn", "bn": "bn", "trillion": "tn", "tn": "tn"}
_UP = frozenset("grew grow grows growing growth rose rise rises rising risen increase increased increases increasing gain gained gains "
                "climb climbed climbs jump jumped jumps surge surged soar soared boost boosted higher".split())
_DOWN = frozenset("fell fall falls falling fallen drop dropped drops dropping decline declined declines declining decrease decreased decreases "
                  "decreasing lost loss losses shrank shrink shrinks shrunk slump slumped dip dipped dips plunge plunged lower".split())


def figures_in(text: str) -> list[tuple]:
    """Each figure of a text with what it counts, in order, repeats kept: ``(as written, (currency, value, scale, unit))``.

    ``£1.2m`` is ('GBP', 1.2, 'm', ''), ``2 million people`` (None, 2.0, 'm', ''), ``10%`` and ``10 per cent`` (None, 10.0, '', '%'),
    ``10 points`` (None, 10.0, '', 'pt'), ``3x`` (None, 3.0, '', 'x'); ``1,200`` and ``1200`` are the same figure."""
    text = str(text or "")
    out = []
    for m in NUM.finditer(text):
        try:
            val = float(m.group(0).replace(",", ""))
        except ValueError:
            continue
        start, end = m.start(), m.end()
        cur = None
        c = _CUR_BEFORE.search(text[max(0, start - 5):start])
        if c:
            cur = _CURRENCY.get(c.group(1).strip().lower())
            start -= len(c.group(0))
        if start > 0 and text[start - 1] in "-\u2212" and (start < 2 or not text[start - 2].isalnum()):
            val, start = -val, start - 1
        scale = ""
        sc = _SCALE.match(text, end)
        if sc:
            scale, end = _SCALES[(sc.group(1) or sc.group(2)).lower()], sc.end()
        unit = ""
        u = _UNIT.match(text, end)
        if u:
            unit, end = ("%" if (u.group(1) or u.group(2)) else "pt" if u.group(3) else "x"), u.end()
        ca = _CUR_AFTER.match(text, end)
        if ca and cur is None:
            cur, end = _CURRENCY.get(ca.group(1).lower()), ca.end()
        out.append((text[start:end].strip(), (cur, val, scale, unit)))
    return out


def directions_in(text: str) -> set:
    """``{'up', 'down'}``: which way the text says its figures went (grew, rose, fell, dropped; ``up``/``down`` next to a figure)."""
    words = re.findall(r"[a-z]+|\d", str(text or "").lower())
    got = set()
    for i, w in enumerate(words):
        if w in _UP or (w == "up" and any(x.isdigit() for x in words[max(0, i - 2):i + 3])):
            got.add("up")
        if w in _DOWN or (w == "down" and any(x.isdigit() for x in words[max(0, i - 2):i + 3])):
            got.add("down")
    return got


def _tokens(text: str) -> list[str]:
    """The figures as written in a text (``1,200``, ``4.5``), in order, each once."""
    out: list[str] = []
    for t in NUM.findall(str(text or "")):
        if t not in out:
            out.append(t)
    return out


def _say(tokens: list[str]) -> str:
    return tokens[0] if len(tokens) == 1 else ", ".join(tokens[:-1]) + " and " + tokens[-1]


def check_request(r) -> dict:
    """One rewrite ask, checked and trimmed to what the engine reads; raises EditRefused (in words) for one it will not take."""
    if not isinstance(r, dict):
        raise EditRefused("a rewrite ask must be an object")
    rid = str(r.get("id") or "")
    if not _ID.fullmatch(rid):
        raise EditRefused("a rewrite ask needs an id (letters, digits, dots, dashes, colons; at most 80)")
    part = str(r.get("part") or "")
    if not PART.fullmatch(part):
        raise EditRefused(f"rewrite {rid}: only a slide's headline or one of its lines can be written again (part {part or 'missing'})")
    before = clean_title(r.get("before"))
    if not before:
        raise EditRefused(f"rewrite {rid}: the line to write again is empty")
    if len(before) > TEXT_MAX:
        raise EditRefused(f"rewrite {rid}: the line is longer than {TEXT_MAX} characters, so it cannot be written again here")
    refs = r.get("refs") or []
    if not isinstance(refs, list) or not all(isinstance(x, str) and 0 < len(x) <= 200 for x in refs):
        raise EditRefused(f"rewrite {rid}: the line's sources must be a list of refs")
    out = {"id": rid, "part": part, "before": before, "refs": list(dict.fromkeys(refs)), "slide": clean_title(r.get("slide"))[:300],
           "by": who(r.get("by")), "at": str(r.get("at") or "")[:40], "base_sha": str(r.get("base_sha") or "")[:80]}
    if isinstance(r.get("slide_key"), str) and _ID.fullmatch(r["slide_key"]):   # the slide's identity across builds (slide_edit.slide_keys)
        out["slide_key"] = r["slide_key"]
    note = r.get("note")
    if note is not None:
        if not isinstance(note, str) or len(note) > NOTE_MAX:
            raise EditRefused(f"rewrite {rid}: the note must be text of at most {NOTE_MAX} characters")
        if note.strip():
            out["note"] = note.strip()
    return out


def guard(before: str, after) -> str:
    """The new words, checked against the old line: every figure kept, none added, one line. Returns them clean; raises EditRefused."""
    line = clean_title(after if isinstance(after, str) else "")
    if not line:
        raise EditRefused("the Deck agent gave no new words, so the line stays as it is")
    if len(line) > TEXT_MAX:
        raise EditRefused("the new words were far longer than the line, so the line stays as it is")
    old, new = numbers_in(before), numbers_in(line)
    gone = [t for t in _tokens(before) if float(t.replace(",", "")) not in new]
    if gone:
        raise EditRefused(f"the new words dropped {_say(gone)}, so the line stays as it is: writing a line again keeps every figure in it")
    added = [t for t in _tokens(line) if float(t.replace(",", "")) not in old]
    if added:
        raise EditRefused(f"the new words added {_say(added)}, which the line's sources do not give, so the line stays as it is")
    # the same numbers, each with what it counts: its currency, scale (m, bn, million) and unit (%, points, x), as often as before
    fo, fn = figures_in(before), figures_in(line)
    left = [k for _, k in fn]
    lost = []
    for shown, k in fo:
        if k in left:
            left.remove(k)
        else:
            lost.append((shown, k))
    extra = [(shown, k) for shown, k in fn if k in left and not left.remove(k)]
    changed = []
    for shown, k in lost:
        twin = next((x for x in extra if x[1][1] == k[1]), None)
        if twin:
            extra.remove(twin)
            changed.append(f"{shown} to {twin[0]}")
    if changed:
        raise EditRefused(f"the new words changed {_say(changed)}, so the line stays as it is: writing a line again keeps every figure as written,"
                          " with its currency, scale and unit")
    if lost:
        raise EditRefused(f"the new words gave {_say([x[0] for x in lost])} fewer times than the line does, so the line stays as it is")
    if extra:
        raise EditRefused(f"the new words gave {_say([x[0] for x in extra])} more times than the line does, so the line stays as it is")
    if fo:
        was, now = directions_in(before), directions_in(line)
        say = {"up": "went up", "down": "went down"}
        if now - was and was - now:
            raise EditRefused(f"the new words say the figures {' and '.join(say[x] for x in sorted(now - was))} where the line says they "
                              f"{' and '.join(say[x] for x in sorted(was - now))}, so the line stays as it is")
        if now - was:
            raise EditRefused(f"the new words say the figures {' and '.join(say[x] for x in sorted(now - was))}, which the line does not say, "
                              "so the line stays as it is")
        if was - now:
            raise EditRefused(f"the new words no longer say the figures {' and '.join(say[x] for x in sorted(was - now))}, so the line stays as it is")
    return line


def _user(r: dict) -> str:
    return (f"<slide>{r.get('slide') or ''}</slide>\n<line>{r['before']}</line>\n"
            + (f"<note>{r['note']}</note>\n" if r.get("note") else "")
            + "Write this line again, keeping to the rules.")


def claude_line(system: str, user: str) -> tuple:
    """One JSON call on MODEL through brief_llm (Claude only, ADR 0006): ``(reply, usage)``; the reply is None when no usable answer came."""
    from . import spec, stages   # noqa: I001  (first: stages puts the engine folder on the path brief_llm is imported from)
    import brief_llm as L
    t = time.time()
    with L.pinned_effort("low"), L.call_options(timeout=stages.CALL_TIMEOUT_S, max_retries=0), L._stats_scope() as led:
        obj = L._json_call(user, system=system, model=MODEL, only_model=True, whole=True, max_tokens=1000, retries=1,
                           transient_retries=stages.TRANSIENT_RETRIES, backoff=stages.TRANSIENT_BACKOFF)
    usage = {k: int(led.get(k, 0) or 0) for k in ("prompt_tokens", "completion_tokens", "cache_read_tokens", "cache_creation_tokens")}
    usage.update(model=MODEL, secs=round(time.time() - t, 1), calls=int(led.get("calls", 0) or 0))
    real = led.get("usd") or led.get("cost_usd")
    usage["usd"] = round(float(real), 4) if real else spec.estimate_usd(MODEL, usage["prompt_tokens"], usage["completion_tokens"],
                                                                        usage["cache_read_tokens"], usage["cache_creation_tokens"])
    return obj, usage


def read_ledger(stages: Path) -> dict:
    try:
        v = json.loads((Path(stages) / LEDGER).read_text())
    except (OSError, ValueError):
        v = {}
    v = v if isinstance(v, dict) else {}
    u = v.get("usage") if isinstance(v.get("usage"), dict) else {}
    return {"rewrites": dict(v.get("rewrites") or {}), "usage": {"usd": float(u.get("usd") or 0), "calls": int(u.get("calls") or 0)}}


def write_ledger(stages: Path, ledger: dict) -> None:
    Path(stages).mkdir(parents=True, exist_ok=True)
    (Path(stages) / LEDGER).write_text(json.dumps(ledger, indent=1, ensure_ascii=False))


def act(stages: Path, asks, live: bool, call=None) -> dict:
    """Act on the rewrite asks not handled yet, in order. ``call(system, user) -> (reply, usage)`` is the model (claude_line when left
    out). Returns ``{handled: [ids], notices: [..]}``; each handled ask is in the ledger with its status, its message and, when done,
    its new words."""
    call = call or claude_line
    ledger = read_ledger(stages)
    out: dict = {"handled": [], "notices": []}
    for raw in asks if isinstance(asks, list) else []:
        try:
            r = check_request(raw)
        except EditRefused as e:
            rid = str(raw.get("id") or "") if isinstance(raw, dict) else ""
            if _ID.fullmatch(rid) and rid not in ledger["rewrites"]:
                ledger["rewrites"][rid] = {"status": "refused", "message": str(e), "part": str(raw.get("part") or "")[:40]}
                out["handled"].append(rid)
                out["notices"].append(str(e))
            continue
        if r["id"] in ledger["rewrites"]:
            continue
        rec = {"part": r["part"], "before": r["before"], "refs": r["refs"], "base_sha": r["base_sha"], "by": r["by"], "at": r["at"], **({"note": r["note"]} if r.get("note") else {}),
               **({"slide_key": r["slide_key"]} if r.get("slide_key") else {})}
        try:
            if not live:
                raise EditRefused("a recorded run cannot write a line again: writing it again needs a live run, so the line stays as it is")
            try:
                reply, usage = call(SYSTEM, _user(r))
            except Exception as e:   # noqa: BLE001  (no model reachable, a transport fault after the retries: said, never a fake line)
                usage = getattr(e, "usage", None) or {}
                reply = None
            ledger["usage"]["usd"] = round(ledger["usage"]["usd"] + float((usage or {}).get("usd") or 0), 4)
            ledger["usage"]["calls"] += int((usage or {}).get("calls") or 1)
            if not isinstance(reply, dict):
                raise EditRefused("the Deck agent could not be reached to write the line again, so it stays as it is: try again later")
            after = guard(r["before"], reply.get("line"))
            if after == r["before"]:
                raise EditRefused("the Deck agent wrote the same words again, so nothing changed")
            ledger["rewrites"][r["id"]] = {**rec, "status": "done", "after": after, "message": "written again; its figures and sources are kept"}
        except EditRefused as e:
            ledger["rewrites"][r["id"]] = {**rec, "status": "refused", "message": str(e)}
            out["notices"].append(f"Write it again: {e}.")
        out["handled"].append(r["id"])
    if out["handled"]:
        write_ledger(stages, ledger)
    return out


def entries(stages: Path, have=()) -> list:
    """The done rewrites as ``review.edits`` entries (op ``rewrite``), in the order they were asked, leaving out the ids in ``have``
    (the entries the document already holds). The refs are the line's own, carried over."""
    seen = set(have or ())
    out = []
    for rid, v in read_ledger(stages)["rewrites"].items():
        if rid in seen or v.get("status") != "done" or not v.get("after"):
            continue
        out.append({"id": rid, "part": v["part"], "op": "rewrite", "before": v.get("before", ""), "after": v["after"], "refs": list(v.get("refs") or []),
                    "base_sha": v.get("base_sha", ""), "note": v.get("note", ""), "by": "agent:deck", "asked_by": v.get("by", ""), "at": v.get("at", ""),
                    **({"slide_key": v["slide_key"]} if v.get("slide_key") else {})})
    return out


def view(stages: Path) -> dict:
    """``run.human.rewrites``: each handled ask's status, message, part and (when done) its new words; {} when there is none."""
    keep = ("status", "message", "part", "after")
    rw = {k: {kk: vv for kk, vv in v.items() if kk in keep} for k, v in read_ledger(stages)["rewrites"].items()}
    return {"rewrites": rw} if rw else {}
