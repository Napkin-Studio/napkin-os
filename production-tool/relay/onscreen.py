"""Clock times kept out of a clip's prompt unless a shot asks for words on screen (UAT 2026-11-21, F11: "A dark
shared kitchen, 1 a.m." reached Omni Flash as words, and it burned "1 a.m. 1 a.m." into the take despite "No
text"). A video model told a time draws it; the time of day is said as light and hour words instead."""

from __future__ import annotations

import re

TIME = re.compile(r"(?P<at>\bat\s+)?\b(?P<h>\d{1,2})(?::(?P<m>\d{2}))?\s*(?P<ap>a\.?\s?m\.?|p\.?\s?m\.?)(?=[\s,.;:!?)]|$)", re.I)
# A shot that asks for words on screen keeps its time: a clock face, a sign or a screen that shows it.
ON_SCREEN = re.compile(r"\b(clock|watch face|display|screen (?:shows|reads)|reads|sign|caption|title card|super|text on screen|on-screen)\b", re.I)


def _hour_words(h: int, pm: bool) -> str:
    h = h % 12 + (12 if pm else 0)
    if h < 5:
        return "in the small hours"
    if h < 12:
        return "in the morning"
    if h < 17:
        return "in the afternoon"
    if h < 21:
        return "in the evening"
    return "late at night"


def asks_on_screen(inp: dict) -> bool:
    """Whether a shot of the clip asks for words on screen (its action or direction)."""
    shots = inp.get("shots") or ([inp["shot"]] if inp.get("shot") else [])
    return any(ON_SCREEN.search(f"{s.get('action') or ''} {s.get('direction') or ''}") for s in shots if isinstance(s, dict))


def soften(prompt: str) -> str:
    """The prompt with each clock time said as the time of day ("at 1 a.m." -> "in the small hours")."""
    def word(m: re.Match) -> str:
        said = _hour_words(int(m.group("h")), m.group("ap").lower().startswith("p"))
        # "a.m." that also ended its sentence keeps the full stop.
        rest = m.string[m.end():]
        ends = m.group(0).endswith(".") and (not rest or rest[0] == "\n" or re.match(r"\s+[A-Z]", rest))
        return said + "." if ends else said
    out = TIME.sub(word, prompt)
    return re.sub(r"(in the small hours|in the morning|in the afternoon|in the evening|late at night)(\s+\1)+", r"\1", out)


def apply(job: dict, inp: dict) -> None:
    """In place: the provider job's prompt without clock times, unless a shot asks for words on screen."""
    prompt = job.get("prompt")
    if not prompt or asks_on_screen(inp):
        return
    job["prompt"] = soften(prompt)


# ── On-screen copy (features/pt-context-budgets.clan, owner 2026-12-11) ──────────────────────────────────────────────
#
# An end line, a legal line, a super or a line to carry word for word is copy: the end card and the edit put it on screen
# (composited in post: rooms/timelineModel.ts, the end card's line and legal), so an image or a video model never reads
# it, or it paints it (the live Producer test of 2026-12-10: "End line: Stay a while." in a linked note went whole into a
# reference picture's prompt). The forms are the web's (web/src/brief/model.ts endLineOf and legalOf, ported here), and
# contracts/examples/onscreen-lines.json holds the cases both sides test against. Only an op that paints (common
# opReads `paints`) has its copy taken out, and never on a shot of kind end_card.

_LETTER = r"[^\W_]"
_OPENS = re.compile(r"(?:^|(?<=[\s(]))['\"‘“](?=" + _LETTER + ")")
_CLOSES = re.compile(r"(?<=[^\W_.!?,]|[.!?,])['\"’”](?=$|[\s.,;:!?)])")
_DOUBLE = re.compile(r"[\"“„«]([^\"“”„«»]+)(?:[\"”»]|$)")
_SINGLE = re.compile(r"(?:^|[\s:(–—-])['‘](.+?)['’](?=$|[\s.,;:!?)–—-])")
_END_LABEL = (r"(?:end(?:s|ing)?\s+(?:on|with)\s+(?:the\s+)?(?:line|words|super)|end[\s-]?line|sign[\s-]?off(?:\s+line)?"
              r"|tag[\s-]?line|brand\s+line)")
_END = re.compile(r"\b" + _END_LABEL + r"\b\s*(?:[:\-–—]\s*)?(.+)$", re.I)
_END_WORDS = re.compile(r"\b(?:end(?:s|ing)?\s+(?:on|with|line)|end[\s-]?line|sign[\s-]?off|tag[\s-]?line|brand\s+line)\b", re.I)
_LINE_VERB = re.compile(r"^(?:(?:must|should|will|shall)\s+(?:be|read|say)|reads?|says?|is|to\s+be|as|of)\b\s*[:\-–—]?\s*", re.I)
_VERBATIM = re.compile(r"\b(?:word\s+for\s+word|verbatim|exactly\s+as\s+written)\b", re.I)
_WARNING = re.compile(r"\b(?:caffeine|alcohol|health warning|not recommended for|pregnan\w*|contains (?:caffeine|alcohol|nuts|sulphites|"
                      r"allergens?)|keep out of (?:the )?reach of children|read the label(?: before use)?)\b", re.I)
_CARRY = re.compile(r"\b(?:must\s+(?:carry|include)|carr(?:y|ies)|include)\b", re.I)
_LEGAL_LABEL = re.compile(r"^(?:legal(?:\s+line)?|disclaimer|small print)\s*[:\-–—]\s*", re.I)
_WARNING_LABEL = re.compile(r"^(?:(?:show|add|carry|include)\s+)?(?:the\s+)?(?:(?:health|caffeine|alcohol)\s+)?warning\s*[:\-–—]\s*", re.I)
_CARRY_LABEL = re.compile(r"^(?:the\s+(?:film|ad|card|end card)\s+)?(?:must\s+|should\s+)?(?:carr(?:y|ies)|include)\s*[:\-–—]?\s*", re.I)
_LEGAL_WORDS = re.compile(r"\b(legal|disclaimer|small print|drink(?:\s+\w+)?\s+responsibl[ey]|responsibl[ey]|18\+|over[\s-]18|t&cs?"
                          r"|terms\s+(?:and|&)\s+conditions|terms apply|age[\s-]?(?:gate|verif)\w*)(?!\w)", re.I)
_FORMS = re.compile(r"\b(?:must\s+)?(?:carry|carries|include)\b\s*[:\-–—]?\s*['\"‘“]", re.I)
# A super or other words laid over the picture: "Super: …", "On screen: …", "Caption: …", "Title card: …", "Headline: …".
_SUPER = re.compile(r"^(?:the\s+)?(?:super|on[\s-]?screen(?:\s+text)?|caption|title\s+card|headline|cta|call\s+to\s+action)\s*[:\-–—]\s*(.+)$", re.I)
# A line worded as a prohibition is a don't, never copy ("Don't show the end line before the end card").
_NEGATIVE = re.compile(r"^\s*(?:don['’]?t|do not|never|avoid|no)\b", re.I)
_QUOTE_EDGES = re.compile(r"^[\"'“‘]+|[\"'”’]+$")


def quoted(text: str) -> str | None:
    """The words inside the first pair of quotes (web lib/quotes.ts quoted), trimmed; None when nothing is quoted."""
    t = (text or "").strip()
    hit = _DOUBLE.search(t) or _SINGLE.search(t)
    words = hit.group(1).strip() if hit else ""
    return words or None


def whole_mandatories(items: list | None) -> list[str]:
    """Mandatories with a quoted line cut into two items put back together (web brief/model.ts wholeMandatories)."""
    def open_(t: str) -> bool:
        return len(_OPENS.findall(t)) > len(_CLOSES.findall(t))
    out: list[str] = []
    held: str | None = None
    for m in items or []:
        t = m if held is None else f"{held} {str(m).strip()}"
        if open_(t):
            held = t
        else:
            out.append(t)
            held = None
    if held is not None:
        out.append(held)
    return out


def end_line_of(mandatories: list | None) -> str | None:
    """The line the brief ends on (web endLineOf)."""
    items = whole_mandatories(mandatories)
    for m in items:
        hit = _END.search(m.strip())
        if not hit:
            continue
        line = quoted(hit.group(1)) or _QUOTE_EDGES.sub("", _LINE_VERB.sub("", hit.group(1).strip())).strip()
        if line:
            return line[:200]
    for m in items:
        if (not _VERBATIM.search(m) or _CARRY.search(m) or _LEGAL_LABEL.match(m.strip()) or _WARNING.search(m)
                or re.search(r"\b(?:legal|disclaimer|small print|label)\b", m, re.I)):
            continue
        line = quoted(m)
        if line and re.search(r"\S\s+\S|\S{3,}", line):
            return line[:200]
    return None


def legal_of(mandatories: list | None) -> str | None:
    """The legal line the brief carries (web legalOf): the words to carry only, never a "To confirm: …" tail."""
    items = whole_mandatories(mandatories)
    for m in [*(x for x in items if _FORMS.search(x)), *(x for x in items if not _FORMS.search(x))]:
        text = re.sub(r"\s*\bTo confirm\s*:[\s\S]*$", "", m.strip(), flags=re.I).strip()
        keyword = bool(_LEGAL_WORDS.search(text))
        warned = bool(_WARNING.search(text)) and bool(_CARRY.search(text) or re.search(r"\bwarning\b", text, re.I) or quoted(text))
        carried = bool(re.search(r"\b(?:must\s+)?carry\b\s*[:\-–—'\"‘“]", text, re.I))
        if not keyword and not warned and not carried and not (_FORMS.search(m) and not _END_WORDS.search(m)):
            continue
        q = quoted(text)
        if q is not None and not (re.search(r"\S\s+\S", q) and (re.search(r"[.!?]", q) or _WARNING.search(q))):
            continue
        said = q if q is not None else _LINE_VERB.sub("", _CARRY_LABEL.sub("", _WARNING_LABEL.sub("", _LEGAL_LABEL.sub("", text))))
        line = _QUOTE_EDGES.sub("", said).strip()
        if line:
            return line[:200]
    return None


# In a note's prose a line is copy only when it is said as copy: a label with a colon, a dash or a quote after it ("End
# line: …", "Tagline is '…'"), a line to carry quoted, or a legal phrase ("Please drink responsibly", "18+", "Terms
# apply"). A sentence that only mentions an end, a line or the law ("We end on the line of boats", "a responsible
# keeper") is the note's own words.
_PROSE_END = re.compile(r"\b" + _END_LABEL + r"\s*(?:(?:must|should|will|shall)\s+(?:be|read|say)|reads?|says?|is|to\s+be)?\s*[:\-\u2013\u2014\"'\u2018\u201c]", re.I)
_PROSE_LEGAL = re.compile(r"\bdrink(?:\s+\w+)?\s+responsibl[ey]|18\+|\bover[\s-]18\b|\bt&cs?\b|\bterms\s+(?:and|&)\s+conditions\b|\bterms apply\b", re.I)


def copy_of(line: str, prose: bool = False) -> str | None:
    """The words a line puts on screen, when it is copy (an end line, a legal line, a super, a line to carry word for
    word); None when it is not (a don't, a direction, a fact). `prose`: a sentence of a note, read strictly (_PROSE_END,
    _PROSE_LEGAL); a brief's mandatory is read as the web reads it (endLineOf, legalOf)."""
    text = (line or "").strip()
    if not text or _NEGATIVE.match(text):
        return None
    if not prose or _PROSE_END.search(text) or not _END_WORDS.search(text):
        found = end_line_of([text])
        if found:
            return found
    if not prose or (_LEGAL_LABEL.match(text) or _WARNING_LABEL.match(text) or _FORMS.search(text) or _PROSE_LEGAL.search(text)
                     or (_WARNING.search(text) and (_CARRY.search(text) or quoted(text)))):
        found = legal_of([text])
        if found:
            return found
    hit = _SUPER.match(text)
    if hit:
        return (quoted(hit.group(1)) or _QUOTE_EDGES.sub("", hit.group(1).strip()).strip()) or None
    if _END_WORDS.search(text) and quoted(text):  # "Include 'Flat out good.' as the end line"
        return quoted(text)
    return None


def _quote_spans(text: str) -> list[tuple[int, int]]:
    """Where the quoted runs are (an apostrophe is not a quote), so a sentence is never split inside one."""
    spans: list[tuple[int, int]] = []
    at = 0
    while True:
        o = _OPENS.search(text, at)
        if not o:
            return spans
        start = o.end() - 1
        c = _CLOSES.search(text, start + 1)
        if not c:
            return spans
        spans.append((start, c.end()))
        at = c.end()


def _sentences(line: str) -> list[str]:
    masked = list(line)
    for a, b in _quote_spans(line):
        for i in range(a, b):
            masked[i] = "x"
    flat = "".join(masked)
    ends = {m.end() for m in re.finditer(r"[.!?]+(?:\s+|$)", flat)}
    # A quoted line that ends its sentence ('... carry "Please enjoy responsibly." Show the bottle.') ends it there too.
    for a, b in _quote_spans(line):
        after = re.match(r"\s+(?=[A-Z])", line[b:])
        if line[b - 2:b - 1] in (".", "!", "?") and after:
            ends.add(b + after.end())
    out, at = [], 0
    for end in sorted(ends):
        out.append(line[at:end])
        at = end
    if at < len(line):
        out.append(line[at:])
    return [s for s in out if s.strip()]


# A label that starts a sentence and whose words run on unquoted to the end of the line ("End on the line: Lumo. Dein
# Licht."): the whole rest of the line is the copy.
_LABEL_START = re.compile(r"^\s*(?:the\s+)?(?:" + _END_LABEL + r"|legal(?:\s+line)?|disclaimer|small print|super"
                          r"|on[\s-]?screen(?:\s+text)?|caption|title\s+card|headline)\s*(?:(?:must|should|will|shall)\s+(?:be|read|say)"
                          r"|reads?|says?|is)?\s*[:\-\u2013\u2014]\s*(?P<rest>.*)$", re.I)


def _repeats_out(text: str, words: list[str]) -> str:
    """`text` without a quoted repeat of any copy line ("Kilbeg Tea, 'Stay a while'." -> "Kilbeg Tea.")."""
    for w in words:
        core = w.strip().rstrip(".!?,;:").strip()
        if len(core) < 3:
            continue
        text = re.sub(r"\s*[,;:–—-]?\s*['\"‘“]\s*" + re.escape(core) + r"\s*[.!?,]?\s*['\"’”]", "", text, flags=re.I)
    text = re.sub(r"\s+([.,;:!?])", r"\1", text)
    text = re.sub(r"([,;:])(?=[.!?])", "", text)
    return re.sub(r"[ \t]{2,}", " ", text).strip()


def strip_copy(text: str, words: list[str] | None = None) -> tuple[str, list[str]]:
    """`text` (a linked note, a document) without its on-screen copy, and the copy's words: a sentence that is copy goes
    whole; a label that starts a sentence with unquoted words takes the rest of its line; a quoted repeat of a copy line
    elsewhere goes too. `words`: copy already found elsewhere (the brief's), taken out of this text as well."""
    found: list[str] = list(words or [])
    lines = []
    for line in (text or "").split("\n"):
        kept: list[str] = []
        sentences = _sentences(line)
        for i, s in enumerate(sentences):
            label = _LABEL_START.match(s)
            if label and not _NEGATIVE.match(s) and not quoted(label.group("rest")) and label.group("rest").strip():
                rest = " ".join([label.group("rest").strip(), *(x.strip() for x in sentences[i + 1:])])
                found.append(_QUOTE_EDGES.sub("", _LINE_VERB.sub("", rest)).strip())
                break
            copy = copy_of(s, prose=True)
            if copy:
                found.append(copy)
                continue
            kept.append(s.strip())
        lines.append(" ".join(kept))
    out = _repeats_out("\n".join(lines), found)
    out = "\n".join(x for x in out.split("\n") if x.strip()) if out.strip() else ""
    return out, [w for w in dict.fromkeys(found) if w]
