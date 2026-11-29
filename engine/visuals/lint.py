"""The picture-prompt lint (deck-image-gen). It fails closed: a subject, a Replace note or an assembled style block passes only if every word is
on the allow-list (data/common_words.txt: about 40,000 common English words, SCOWL size 35, plus words/visual.txt, reviewed by PR) and it holds nothing a picture model should be told: a capital letter
in mid-sentence (a name), a digit, a spelled-out number, a quotation mark, 'in the style of', any banned imagery, or anything from a part a
person marked Confidential (a deny-list of the marked texts: every word not on the list, their 3-word shingles, and a paraphrase test)."""
from __future__ import annotations

import re
import unicodedata
from functools import lru_cache
from pathlib import Path

WORDS = Path(__file__).resolve().parent / "words"
DATA = Path(__file__).resolve().parent / "data"
#: Well-known brand words that never pass, even lower-cased and even if a word list holds them (the capital check only sees capitalised ones).
BRAND_WORDS = frozenset("apple coca cola coke pepsi nike adidas google ford amazon facebook instagram twitter microsoft tesla uber netflix samsung sony toyota bmw ikea starbucks mcdonald disney lego visa gucci prada rolex honda nissan walmart tesco oracle intel nvidia yahoo youtube tiktok whatsapp snapchat spotify paypal ebay airbnb zara chanel dior hermes levi reebok puma nestle unilever heineken guinness".split())
NUMBER_WORDS = set("one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty thirty forty fifty sixty seventy eighty ninety hundred thousand million billion dozen half".split())
#: A number word's value, for the sourced-number check (owner, 29 Nov 2026).
WORD_VALUES = {**{w: float(i) for i, w in enumerate("zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen "
                                                      "sixteen seventeen eighteen nineteen twenty".split())},
               **{w: float(10 * i) for i, w in enumerate("thirty forty fifty sixty seventy eighty ninety".split(), 3)},
               "hundred": 100.0, "thousand": 1000.0, "million": 1e6, "billion": 1e9, "dozen": 12.0, "half": 0.5}
_DIGITS = re.compile(r"\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?")


def unsourced_number(text: str, numbers=None) -> str | None:
    """Why ``text`` may not go to a picture model for a number, or None. Owner decision, 29 Nov 2026 (it replaces "refuse every number"):
    a digit or a number in words passes only when ``numbers`` (the deck's sourced numbers: deck.validate.number_corpus, the set the figure
    guard and numbers_trace read, as floats) holds its value. A small object count ('two cups') is a number too. With no corpus nothing is
    sourced, so every number is refused, as before."""
    have = {float(n) for n in (numbers or ())}
    for m in _DIGITS.finditer(str(text or "")):
        try:
            v = float(m.group(0).replace(",", ""))
        except ValueError:
            v = None
        if v is None or v not in have:
            return "it holds a digit no input states" if not have else f"{m.group(0)!r} is a number no input states"
    for w in tokens(text):
        if w in NUMBER_WORDS and WORD_VALUES.get(w) not in have:
            return f"{w!r} is a number in words" + (" no input states" if have else "")
    return None


QUOTES = set("\"'`«»“”‘’„‚‹›「」『』")
STYLE_OF = re.compile(r"\b(in the style of|style of|in the manner of|inspired by|à la)\b", re.I)
MARKED_SHARED_WORDS = 3     # a subject that shares this many distinct content words with one marked text is a paraphrase of it


@lru_cache(maxsize=1)
def allowed() -> frozenset:
    out = set()
    for d, f in ((DATA, "common_words.txt"), (WORDS, "visual.txt")):
        for ln in (d / f).read_text().splitlines():
            ln = ln.strip().lower()
            if ln and not ln.startswith("#"):
                out.add(ln)
    return frozenset(out - BRAND_WORDS)


def ascii_only(text: str) -> bool:
    """True when the text, and its NFKC form, is printable ASCII (a space, a newline or a tab included) and nothing else."""
    s = str(text or "")
    ok = lambda x: all(32 <= ord(c) <= 126 or c in "\n\t" for c in x)  # noqa: E731
    return ok(s) and ok(unicodedata.normalize("NFKC", s))


def tokens(text: str) -> list[str]:
    return re.findall(r"[a-z]+", str(text).lower())


def lint_text(text: str, banned=(), deny: dict | None = None, allow=(), numbers=None) -> str | None:
    """Why this text may not go to a picture model, or None when it is clean. ``allow``: extra words that pass (the banned imagery named in
    a 'Never show' line: curated by a pack steward or a brand, and a pack refuses digits and quotes already). ``numbers``: the deck's sourced
    numbers; a number in the text passes only when it is one of them (unsourced_number)."""
    t = str(text or "")
    if not t.strip():
        return "it is empty"
    if not ascii_only(t):
        return "it holds a character outside printable ASCII (fullwidth, non-Latin, invisible, emoji or a symbol form of a digit)"
    if deny:
        why = confidential_hit(t, deny)
        if why:
            return why
    if any(c in QUOTES for c in t):
        return "it holds a quotation mark"
    why = unsourced_number(t, numbers)   # owner, 29 Nov 2026: a number the deck's inputs state passes; any other is refused
    if why:
        return why
    if STYLE_OF.search(t):
        return "it asks for the style of someone"
    # a capital letter that does not start a sentence reads as a name
    for m in re.finditer(r"(?<![.!?:]\s)(?<!^)\b[A-Z][a-z]+", t):
        before = t[:m.start()].rstrip()
        if before and before[-1] not in ".!?:(\n":
            return f"{m.group(0)!r} is a capital in mid-sentence (a name)"
    # Hard rules only (owner, 26 Nov 2026): there is no approved-word list any more. A describing word ('unhurried', 'tarmac', 'shopfronts')
    # passes; a name, an unsourced number, a brand, a quotation mark, a style of someone and banned imagery are still refused. (``allowed()`` stays
    # only for the Confidential deny-list below, which #370 removes.)
    if re.search(r"\b[A-Z][a-z]+[- ]style\b", t):      # "Banksy style": a name before "style", even where a sentence starts (the list caught it)
        return "it asks for the style of someone"
    for w in tokens(t):
        if w in BRAND_WORDS or (w.endswith("s") and w[:-1] in BRAND_WORDS):
            return f"{w!r} is a brand name"
    low = t.lower()
    for b in banned or ():
        if re.search(rf"\b{re.escape(str(b).lower())}s?\b", low):
            return f"it names banned imagery ({b})"
    return None


def deny_list(marks) -> dict:
    """What a subject may not carry, built from the marked texts: ``{"words": {...}, "shingles": {...}, "texts": [content word sets]}``. Every
    word of a marked text that is not on the common list (codenames, names, figures) is denied; so is every 3-word run of it."""
    ok = allowed()
    words, shingles, texts, whole = set(), set(), [], False
    for m in marks or ():
        if not ascii_only(m.get("text") if isinstance(m, dict) else m):
            whole = True   # marked text this lint cannot read word by word (non-Latin, fullwidth, invisible) is denied as a whole
        toks = tokens(m.get("text") if isinstance(m, dict) else m)
        words |= {w for w in toks if w not in ok}
        shingles |= {tuple(toks[i:i + 3]) for i in range(len(toks) - 2)}
        for d in re.findall(r"\d+", str(m.get("text") if isinstance(m, dict) else m)):
            words.add(d)
        texts.append({w for w in toks if len(w) >= 4})
    return {"words": words, "shingles": shingles, "texts": texts, "whole": whole}


def confidential_hit(text: str, deny: dict) -> str | None:
    if deny.get("whole"):
        return "would draw on a Confidential part"
    toks = tokens(text)
    for w in toks:
        if w in deny["words"]:
            return "would draw on a Confidential part"
    for i in range(len(toks) - 2):
        tri = tuple(toks[i:i + 3])
        if tri in deny["shingles"]:
            return "would draw on a Confidential part"
    mine = {w for w in toks if len(w) >= 4}
    for ms in deny["texts"]:
        if len(mine & ms) >= MARKED_SHARED_WORDS:
            return "would draw on a Confidential part"
    if re.search(r"\d", text) and any(re.fullmatch(r"\d+", w) for w in deny["words"]):
        return "would draw on a Confidential part"
    return None


# ---------------------------------------------------------------------------------------------------------- the scene lint (picture plan)
# Hard rules only (owner decision, 26 Nov 2026, #374): the scene lint refuses exactly what lint_text refuses with no Confidential deny-list
# and no approved-word list (a printable-ASCII shape, no quotation mark, no capital in mid-sentence, no style of someone, no brand, no banned
# imagery), plus a per-brief name in any case (``names``). Numbers (owner decision, 29 Nov 2026): a digit or a number in words passes only
# when the deck's inputs state it (``numbers``, unsourced_number), in both lints. An everyday describing word ('kraft', 'pegboard') passes.


#: Words a capital never makes a name on its own (a sentence's first word): pronouns, articles, quantifiers, connectives.
NOT_NAMES = frozenset("""a an the this that these those they them their there here he she his her it its we our you your i my me
most many some several few all both each every any other others another one no none not but and or so yet if when while where after
before because although though as at by for from in into of on onto to with without during per via also only just even still then
""".split())


def names_used(text: str) -> list:
    """The capitalised words ``text`` uses as names, its common words included (Codex review: a person called 'Will' was dropped as a common
    word, so a scene starting 'Will ...' passed): a word not on the common list; a possessive ('Rose's'); a capital in mid-sentence; a
    sentence's first word the text never writes in lower case ('Kind dominates the category'); or a sentence's first word set off as a
    person ('Will, a retired farmer'). NOT_NAMES never are. Each name without its possessive."""
    t = str(text or "")
    ok = allowed()
    lower = set(re.findall(r"\b[a-z][a-z'’-]*", t))
    out = []
    for m in re.finditer(r"\b[A-Z][A-Za-z'’-]{2,}", t):
        w = re.sub(r"(?:['’]s|s['’])$", "", m.group(0))
        f = w.lower()
        if len(w) < 3 or f in NOT_NAMES:
            continue
        before = t[:m.start()].rstrip()
        first = not before or before[-1] in ".!?:;(\n"
        possessive = w != m.group(0)
        appositive = bool(re.match(r",\s+(?:a|an|the|who|aged|our|his|her)\b|\s*,\s*\d", t[m.end():]))
        if f not in ok or possessive or not first or f not in lower or appositive:
            out.append(w)
    return list(dict.fromkeys(out))


def name_words(names) -> dict:
    """A per-brief names deny-list from ``names`` (client, brands, products, competitors, people, places, job codes, and every capitalised
    word of the brief that is not a common word): ``{"words": {...}, "phrases": [...]}``, all lower case."""
    ok = allowed()
    words, phrases = set(), []
    for n in names or ():
        toks = tokens(n)
        if len(toks) > 1:
            phrases.append(" ".join(toks))
        words |= {t for t in toks if len(t) >= 3 and (t not in ok or len(toks) == 1)}
    return {"words": words, "phrases": phrases}


#: Typographic marks a model writes in plain prose, as their ASCII forms (a scene card is normalised before it is linted or sent).
TYPOGRAPHIC = {"\u2019": "'", "\u2018": "'", "\u201c": "", "\u201d": "", "\u2014": ", ", "\u2013": "-", "\u2026": "...", "\u00a0": " ", "\u00ad": ""}


def plain(text: str) -> str:
    """``text`` with typographic apostrophes, dashes, ellipses and spaces as plain ASCII (curly double quotes dropped)."""
    t = str(text or "")
    for k, v in TYPOGRAPHIC.items():
        t = t.replace(k, v)
    return re.sub(r"\s+([,.;:])", r"\1", " ".join(t.split()))


def unapostrophe(text: str) -> str:
    """For the lint only: possessives and contractions without their apostrophe (household's -> household, doesn't -> does not,
    o'clock -> clock), so an apostrophe left over is a real quotation mark."""
    t = re.sub(r"\bo'clock\b", "clock", str(text or ""), flags=re.I)
    t = re.sub(r"(?<=[A-Za-z])n't\b", " not", t)
    t = re.sub(r"(?<=[A-Za-z])'(?:re|ll|ve|d|m)\b", "", t)
    t = re.sub(r"(?<=[A-Za-z])'s\b", "", t)
    return re.sub(r"(?<=[A-Za-z]s)'(?=[\s,.;:!?]|$)", "", t)


def lint_scene(text: str, banned=(), names: dict | None = None, numbers=None) -> str | None:
    """Why a scene may not go to a picture model, or None when it may (the picture plan's lint, hard rules only). ``lint_text``'s rules with
    no deny-list and no allow words, on the text with its possessives and contractions unapostrophed (a number passes only when ``numbers``,
    the deck's sourced numbers, holds it); then a brand or per-brief name (``names``: name_words) in any case, a subject's first word
    included."""
    t = str(text or "")
    if not t.strip():
        return "it is empty"
    t = unapostrophe(t)   # a possessive or a contraction is not a quotation mark ('the household's meter', 'doesn't')
    why = lint_text(t, banned, numbers=numbers)   # the same number rule: a figure the deck's inputs state passes (owner, 29 Nov 2026)
    if why:
        return why
    low = " ".join(tokens(t))
    nm = names or {"words": set(), "phrases": []}
    for ph in nm["phrases"]:
        if re.search(rf"\b{re.escape(ph)}\b", low):
            return "it names the client, a brand or a person of this brief"
    for w in tokens(t):
        if w in nm["words"] or (w.endswith("s") and w[:-1] in nm["words"]):
            return "it names the client, a brand or a person of this brief"
    return None
