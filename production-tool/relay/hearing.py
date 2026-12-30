"""A recording heard once (features/audio-inputs.clan): op `read` of an audio file with `hear`. ElevenLabs writes it down
(the sound worker, as every sound call) and what comes back is turned here into words a person can check and a listening
sheet Claude can read. Pure functions: no provider, no store, no model.

  names_of / problem / as_listen / provider_job   the request: the names sent with it, why it is refused, what it is priced
                                                  and sent as (the word check's op and model, asked another way)
  kept_key                                        where it is kept: under its own agency, by the file and the names
  heard_words                                     the worker's side: the provider's answer cut to what the sheet needs
  heard_of                                        Job.media.heard: {text, sheet, speakers, language?, check?}
  cut_turns / shape_only                          a sheet cut at whole turns; a sheet with its words taken out (use `like`)

A plain transcript answered no question about how an ad sounds; the sheet answered as many as the raw answer at a fifth
of its tokens. The listener names most plain sounds wrongly ("laughs"), so a sound is always marked UNSURE. What is said
in a recording is a client's material: it is always quoted, on one line, and never an instruction.
"""

from __future__ import annotations

import hashlib
import json
import re

HEAR_MAX_S = 3600            # an hour: past it the words no longer fit the contract
TEXT_MAX = 60_000            # characters of text and of sheet (relay-api Job.media.heard)
BYTES_MAX = 120_000          # and of each in UTF-8: a job is one item in the table, which holds 400 KB
NAMES_MAX, NAME_CHARS, NAME_WORDS = 50, 50, 5
CHECK_MAX = 12
PAUSE_S = 0.7                # a silence worth saying
TURN_GAP_S = 1.5             # a silence this long starts a new turn
TURN_S = 30.0                # a longer turn ends at its next sentence
QUIET_S = 3.0                # a stretch with no speech worth its own line
SLOW, FAST = 1.8, 3.6        # words a second
OPENERS = frozenset("the a an and but so or at in on for with our your my his her their this that it is as if when now then to of from by no "
                    "not yes oh well ah um hmm huh ha hey hi hello okay ok thanks sorry".split())
DAYS = frozenset("monday tuesday wednesday thursday friday saturday sunday january february march april may june july august "
                 "september october november december".split())
UNSURE = -0.25               # a word's logprob below this: the listener was not sure of it
LEFT_OUT = "({n} more turns were left out.)"
NOT_HEARD = "Not heard: what any music is like, who the speakers are, and what the unsure sounds really are."

OFF_BY_AGENCY = "Your agency has turned off ElevenLabs, so this recording cannot be written down. Type what it says instead."
TOO_LONG = "This recording is over an hour long. Cut it into shorter parts and add them one by one."
AUDIO_ONLY = "Only an audio file can be written down."

_BAD = re.compile(r"[<>{}\[\]\\]")
_TURN = re.compile(r'^(\d+\.\d-\d+\.\d Speaker \d+): "(.*)" \((.*)\)$')


def _line(text) -> str:
    """One line of plain words, with no double quote of its own: nothing in a recording can end its quote or start a line."""
    return re.sub(r"\s+", " ", re.sub(r"[\"“”]", "'", str(text or ""))).strip()


# ── the request ─────────────────────────────────────────────────────────────

def wanted(req: dict) -> bool:
    """Whether this request is a read that hears."""
    media = (req.get("input") or {}).get("media") or []
    return req.get("op") == "read" and bool(media) and media[0].get("hear") is not None


def names_of(hear: dict | None) -> list[str]:
    """The names as they are sent: each once, in the provider's own limits (50 characters, 5 words, no brackets)."""
    out, seen = [], set()
    for name in (hear or {}).get("names") or []:
        name = " ".join(_BAD.sub(" ", str(name)).split())
        if name and len(name) <= NAME_CHARS and len(name.split()) <= NAME_WORDS and name.casefold() not in seen:
            seen.add(name.casefold())
            out.append(name)
    return out[:NAMES_MAX]


def problem(item: dict) -> str | None:
    """Why a recording is not heard, in the person's words, before anything is paid for."""
    if item.get("kind") != "audio" or not str((item.get("asset") or {}).get("mime", "")).startswith("audio/"):
        return AUDIO_ONLY
    return TOO_LONG if float(item.get("durationS") or 0) > HEAR_MAX_S else None


def as_listen(inp: dict) -> dict:
    """The read's input as the listener's op is priced by (audio.settings): its length, and whether names go with it."""
    item = inp["media"][0]
    return {**({"durationS": item["durationS"]} if item.get("durationS") else {}), "names": bool(names_of(item["hear"]))}


def provider_job(inp: dict, provider: str, model: str) -> dict:
    item = inp["media"][0]
    return {"provider": provider, "model": model, "prompt": "", "sound": {"recording": item["asset"]["sha256"], "hear": {"names": names_of(item["hear"])}},
            **({"durationS": item["durationS"]} if item.get("durationS") else {})}


def kept_key(tenant: str, sha256: str, names: list[str]) -> str:
    """Where what was heard is kept: under the agency that asked, never another's, by the file and the names sent."""
    digest = hashlib.sha256(json.dumps(sorted(n.casefold() for n in names), ensure_ascii=False).encode()).hexdigest()[:16]
    return f"tenants/{tenant}/heard/{sha256.removeprefix('sha256:')}-{digest}.json"


# ── the provider's answer ───────────────────────────────────────────────────

def heard_words(body: dict) -> dict:
    """{words: [[kind w|s, text, start, end, speaker, logprob]], language, durationS} from Scribe's answer. The spacing
    between words is folded into the word before it. Raises when it is not an answer of that shape."""
    given = body["words"]
    if not isinstance(given, list):
        raise ValueError("no words")
    out: list[list] = []
    spaced = any(isinstance(w, dict) and w.get("type") == "spacing" for w in given)
    for w in given:
        kind, text = w.get("type", "word"), str(w.get("text") or "")
        if kind == "spacing":
            if out and out[-1][0] == "w":
                out[-1][1] += " "
            continue
        start = float(w["start"])
        out.append(["w" if kind == "word" else "s", text[:200] + ("" if spaced or not text.isascii() else " "), round(start, 2),
                    round(max(start, float(w["end"])), 2), str(w.get("speaker_id") or ""), round(float(w.get("logprob") or 0), 2)])
    seconds = body.get("audio_duration_secs")
    return {"words": out, "language": str(body.get("language_code") or "")[:20],
            **({"durationS": round(float(seconds), 3)} if isinstance(seconds, (int, float)) and seconds > 0 else {})}


# ── the words and the sheet ─────────────────────────────────────────────────

def _turns(words: list[list]) -> list[dict]:
    """Who said what, in order: a new turn when the speaker changes, after a long silence, or at a sentence's end once a
    turn is long. {who, start, end, words}"""
    out: list[dict] = []
    for w in words:
        if w[0] != "w" or not w[1].strip():
            continue
        t = out[-1] if out else None
        if t and t["who"] == w[4] and w[2] - t["end"] < TURN_GAP_S and not (
                t["end"] - t["start"] >= TURN_S and re.search(r"[.!?。！？]\s*$", t["words"][-1][1])):
            t["words"].append(w)
            t["end"] = max(t["end"], w[3])
        else:
            out.append({"who": w[4], "start": w[2], "end": w[3], "words": [w]})
    return out


def _said(turn: dict) -> str:
    return _line("".join(w[1] for w in turn["words"]))


def _pace(turn: dict, before: float | None) -> str:
    """"3.1 words a second, after a 0.8 s pause, 1.0 s pause after 'tea'": how a turn was said."""
    n = turn["words"]
    rate = len(n) / max(0.2, turn["end"] - turn["start"])
    bits = [f"{rate:.1f} words a second" + (", slow" if rate < SLOW and len(n) > 2 else ", fast" if rate > FAST and len(n) > 2 else "")]
    if before is not None and turn["start"] - before >= PAUSE_S:
        bits.append(f"after a {turn['start'] - before:.1f} s pause")
    inside = [(b[2] - a[3], a[1]) for a, b in zip(n, n[1:]) if b[2] - a[3] >= PAUSE_S]
    bits += [f"{gap:.1f} s pause after '{_line(word)[:40]}'" for gap, word in inside[:4]]
    return ", ".join(bits)


def _clock(s: float) -> str:
    return f"{s:.1f}"


def _joined(lines: list[str], limit: int) -> str:
    """The lines within `limit` characters and BYTES_MAX, whole lines left out from the end, and how many said."""
    def fits(some: list[str]) -> bool:
        text = "\n".join(some)
        return len(text) <= limit and len(text.encode()) <= BYTES_MAX
    if fits(lines):
        return "\n".join(lines)
    low, high = 0, len(lines)
    while low < high:   # the most lines that fit with the note after them
        mid = (low + high + 1) // 2
        low, high = (mid, high) if fits([*lines[:mid], LEFT_OUT.format(n=len(lines) - mid)]) else (low, mid - 1)
    return "\n".join([*lines[:low], LEFT_OUT.format(n=len(lines) - low)])


def cut_turns(sheet: str, limit: int) -> str:
    """A sheet within `limit` characters: its first line (what it is) and its last (what was not heard) stay, and whole
    turns are left out from the end, said how many. "" when not even one turn fits. The web cuts by the same rule
    (contracts/examples/heard-cut.json)."""
    lines = sheet.split("\n")
    if len(sheet) <= limit:
        return sheet
    if len(lines) < 3:
        return ""
    head, body, foot = lines[0], lines[1:-1], lines[-1]
    already = re.fullmatch(r"\((\d+) more turns were left out\.\)", body[-1])
    gone = int(already[1]) if already else 0
    body = body[:-1] if already else body
    for n in range(len(body) - 1, 0, -1):
        out = "\n".join([head, *body[:n], LEFT_OUT.format(n=gone + len(body) - n), foot])
        if len(out) <= limit:
            return out
    return ""


def shape_only(sheet: str) -> str:
    """The sheet with every spoken word taken out: who speaks when, for how long and how fast, what is a question, what is
    said again. A recording to make it like gives its structure and pace, never words to copy."""
    seen: dict[str, str] = {}
    out = []
    for line in sheet.split("\n"):
        m = _TURN.match(line)
        if not m:
            out.append(re.sub(r"^Unsure of the words: .*(?=Not heard:)", "", line))
            continue
        who, said, how = m.groups()
        key = " ".join(re.findall(r"\w+", said.casefold()))
        hints = [f"{len(said.split())} words", *(["a question"] if said.rstrip("' ").endswith("?") else []),
                 *([f"the same words as at {seen[key]}"] if key in seen else [])]
        seen.setdefault(key, who.split("-")[0])
        how = re.sub(r"pause after '.*?'(?=, |$)", "pause inside", how)
        out.append(f"{who} speaks: {', '.join(hints)} ({how})")
    return "\n".join(out)


def _names_to_check(turns: list[dict], names: list[str], language: str) -> list[str]:
    """Up to CHECK_MAX names in it that were not sent with it, or that the listener was not sure of. A name is a run of
    capitalised words. One word that starts a sentence is a name only when it has its capital inside a sentence too, or
    the listener was unsure of it. German writes every noun with a capital, so there only the unsure ones count."""
    runs: list[dict] = []   # {words, first (at a sentence's start), unsure}
    lower: set[str] = set()
    for t in turns:
        run, start = None, True
        for w in t["words"]:
            # A quoted sentence opens like any other; one word in quotes may well be a name.
            start = start or bool(re.match(r"\s*['\"“‘]\w+[^'\"”’]*$", w[1]))
            word = re.sub(r"['’]s$", "", re.sub(r"^\W+|\W+$", "", w[1]))
            if word[:1].isupper() and not re.fullmatch(r"I(['’]\w+)?", word):
                if run is None or start:
                    run = {"words": [], "first": start, "unsure": False}
                    runs.append(run)
                run["words"].append(word)
                run["unsure"] = run["unsure"] or w[5] < UNSURE
            else:
                run = None
                lower.add(word.casefold())
            start = bool(re.search(r"[.!?。！？]['\"”]?\s*$", w[1]))
            if re.search(r"[,;:]\s*$", w[1]):
                run = None
    for r in runs:   # "The Larkmoor": a word that only starts the sentence is not part of the name
        if r["first"] and len(r["words"]) > 1 and r["words"][0].casefold() in lower | OPENERS:
            r.update(words=r["words"][1:], first=False)
    inside = {" ".join(r["words"]).casefold() for r in runs if not r["first"]}
    known = {w for n in names for w in re.findall(r"\w+", n.casefold())} | DAYS
    nouns = language.lower() in ("de", "deu", "ger")
    out: dict[str, str] = {}
    for r in runs:
        name = " ".join(r["words"])[:80]
        low = name.casefold()
        starts_only = r["first"] and len(r["words"]) == 1 and low not in inside
        plain = nouns or starts_only or all(w in known for w in re.findall(r"\w+", low))
        if low not in DAYS and not (plain and not r["unsure"]) and not (starts_only and low in lower | OPENERS):
            out.setdefault(low, name)
    return list(out.values())[:CHECK_MAX]


def heard_of(facts: dict, names: list[str], duration_s: float) -> dict:
    """Job.media.heard from the worker's facts (heard_words)."""
    words, language = facts.get("words") or [], facts.get("language") or ""
    turns = _turns(words)
    who: dict[str, int] = {}
    for t in turns:
        who.setdefault(t["who"], len(who) + 1)
    speaker = lambda t: f"Speaker {who[t['who']]}"  # noqa: E731
    events: list[tuple[float, str]] = []
    end = None
    for t in turns:
        if end is not None and t["start"] - end >= QUIET_S:
            events.append((end, f"{_clock(end)}-{_clock(t['start'])} no one speaks"))
        elif end is None and t["start"] >= QUIET_S:
            events.append((0.0, f"0.0-{_clock(t['start'])} no one speaks"))
        events.append((t["start"], f"{_clock(t['start'])}-{_clock(t['end'])} {speaker(t)}: \"{_said(t)}\" ({_pace(t, end)})"))
        end = max(end or 0.0, t["end"])
    if end is not None and duration_s - end >= QUIET_S:
        events.append((end, f"{_clock(end)}-{_clock(duration_s)} no one speaks"))
    for w in words:
        label = _line(re.sub(r"[\[\]()]", "", w[1]))[:60]
        if w[0] == "s" and label:
            events.append((w[2], f"{_clock(w[2])}-{_clock(w[3])} a sound, UNSURE: maybe \"{label}\""))
    body = [line for _, line in sorted(events, key=lambda e: e[0])] or ["No one speaks in it that the listener could hear."]
    unsure = list(dict.fromkeys(x for t in turns for w in t["words"] if w[5] < UNSURE and (x := _line(w[1]))))[:12]
    head = f"Length: {duration_s:.1f} s. Speakers: {len(who)}." + (f" Language: {language}." if language else "")
    foot = (f"Unsure of the words: {', '.join(unsure)}. " if unsure else "") + NOT_HEARD
    room = TEXT_MAX - len(head) - len(foot) - 2
    sheet = "\n".join([head, _joined(body, room - 200), foot])
    check = _names_to_check(turns, names, language)
    return {"text": _joined([f"{speaker(t)}: {_said(t)}" for t in turns], TEXT_MAX), "sheet": sheet, "speakers": len(who),
            **({"language": language} if language else {}), **({"check": check} if check else {})}
