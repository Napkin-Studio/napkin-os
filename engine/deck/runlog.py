"""The run log: one short line per thing a deck build did, on the engine's stdout, so the service log (CloudWatch, the deck sidecar's
``/napkin/<env>/deck`` group) can say why a deck failed, came out with no pictures, or was slow. Before it, that group held only the
server's start line: a run's output lived in its run folder alone.

Every line is::

    deck_run id=<document id> event=<name> key=value key="a value with spaces" ...

one line, flushed as it is written, values quoted when they hold a space, an equals sign or a quote, cut at MAX_VALUE characters. The
lines come from the records the engine already keeps (report.json's stage rows and ``skipped`` list through ``StageRows``, the model
layer's own retry lines through ``engine_line``, the server's segment state), not from a second account of the run.

What a line never holds: the person's prompt, the brief, the client's or the project's name, a prompt sent to a model, an API key, the
Runway secret or an AWS value. Keys are the engine's own words; free text (an exception's message, a model-layer line) is scrubbed
(``scrub``): the secrets in the environment and anything shaped like a key go, and so does every piece of the run's own client text
(``private_of``) the server bound the run with.

Always on, and cheap: nothing is written by a thread no run is bound to (``bind``), so the CLI's own output is untouched.
"""
from __future__ import annotations

import contextlib
import functools
import os
import re
import sys
import threading
import time
import traceback

PREFIX = "deck_run"
#: The longest value a line carries (an exception's message, a model-layer line): longer ones are cut and end with "...".
MAX_VALUE = 200
#: How many frames of a failure's traceback are logged, one line each (the innermost ones).
TRACE_FRAMES = 12
REDACTED = "[redacted]"
PRIVATE = "[private]"

#: Environment variables whose values are secrets wherever they turn up in a line.
_SECRET_NAME = re.compile(r"(SECRET|TOKEN|PASSWORD|PASSWD|API_KEY|ACCESS_KEY|PRIVATE_KEY|CREDENTIAL|SESSION|_KEY$|^AWS_|_PASS$)", re.I)
#: Shapes of secrets that may not be in this process's environment (a key echoed back in an error, a header in a message).
_SECRET_SHAPES = (
    re.compile(r"sk-ant-[A-Za-z0-9_\-]{8,}"),
    re.compile(r"\bkey_[A-Za-z0-9]{16,}"),                     # Runway API secrets
    re.compile(r"\b(?:AKIA|ASIA)[0-9A-Z]{16}\b"),             # AWS access key ids
    re.compile(r"(?i)\bbearer\s+[A-Za-z0-9._~+/\-]+=*"),
)
#: A long base64 run (an AWS secret key, a session token): redacted when it mixes capitals, small letters and digits (a hex hash does not).
_LONG_RUN = re.compile(r"(?<![A-Za-z0-9+/])[A-Za-z0-9+/]{40,}={0,2}")
_SECRET_FIELD = re.compile(r"(?i)\b(authorization|x-api-key|api[_-]?key|secret|token|password|passwd)(\s*[=:]\s*)(\"[^\"]*\"|'[^']*'|\S+)")
_SPACE = re.compile(r"\s+")
#: The pieces a prompt or brief text is cut into for scrubbing: a sentence or a line.
_SENTENCE = re.compile(r"(?<=[.!?;:])\s+|\n+")
_WORD = re.compile(r"\w+")
#: A run of this many words that also stands in the run's client text is client text, wherever it was cut (an error that quotes part
#: of a sentence of the prompt).
GRAM = 4


class _Run:
    __slots__ = ("id", "private", "secrets", "started", "stage", "part", "spent", "t0")

    def __init__(self, run_id: str, private, secrets):
        self.id, self.private, self.secrets = str(run_id), private, secrets
        self.spent, self.t0 = 0.0, time.time()   # what this segment's model calls cost (answered or failed), and when it began
        self.started: set = set()      # the stages whose first model call has been logged (stage_start)
        self.stage = self.part = None  # the stage (and stage d part) whose model call is under way: the model layer's lines name it


_RUN = threading.local()
_LOCK = threading.Lock()


def env_secrets(env=None) -> tuple:
    """The values of this process's secret environment variables (RUNWAYML_API_SECRET, AWS_*, ANTHROPIC_API_KEY ...), longest first."""
    e = os.environ if env is None else env
    vals = {str(v).strip() for k, v in e.items() if _SECRET_NAME.search(k) and len(str(v).strip()) >= 6}
    return tuple(sorted(vals, key=len, reverse=True))


def private_of(req: dict | None) -> tuple:
    """The client text a run's lines must never carry, from the server's checked request: the prompt (whole, by sentence and by line), the
    client, project and agency names, the approver, and the text fields of the brief the deck was spun off from. Longest first."""
    req = req or {}
    out: set = set()
    p = req.get("prompt") if isinstance(req.get("prompt"), dict) else {}

    def text(v, least: int = 12):
        s = _SPACE.sub(" ", str(v or "")).strip()
        if len(s) >= least:
            out.add(s)
        for piece in _SENTENCE.split(str(v or "")):
            piece = _SPACE.sub(" ", piece).strip()
            if len(piece) >= least:
                out.add(piece)

    text(p.get("text"))
    for k in ("client", "project", "agency"):
        text(p.get(k), 3)
    text(req.get("approver"), 3)
    left = [((req.get("brief_upstream") or {}).get("data"))]
    seen = 0
    while left and seen < 400:   # bounded: a brief's own fields, not a walk of everything a request can carry
        v = left.pop()
        if isinstance(v, dict):
            left.extend(v.values())
        elif isinstance(v, list):
            left.extend(v)
        elif isinstance(v, str):
            seen += 1
            text(v)
    return tuple(sorted(out, key=len, reverse=True))


def scrub(value, private=(), secrets=None, limit: int = MAX_VALUE) -> str:
    """``value`` as one line of text a log may keep: whitespace made single spaces, secrets and the run's client text replaced, cut."""
    s = _clean(_SPACE.sub(" ", str(value)).strip(), private, secrets)
    if len(s) > limit:
        s = s[:limit - 3].rstrip() + "..."
    return s


def redact(text: str, limit: int = 1000) -> str:
    """Several lines (a traceback, the engine's last lines) with each line scrubbed as ``scrub`` does, with the run bound to this thread's
    client text when there is one; the lines and their indents stay. For the server's own stderr lines, which reach the service log too."""
    r = current()
    private, secrets = (r.private, r.secrets) if r else ((), env_secrets())
    out = []
    for ln in str(text).split("\n"):
        ln = _clean(ln.rstrip("\r"), private, secrets)
        out.append(ln if len(ln) <= limit else ln[:limit - 3] + "...")
    return "\n".join(out)


def _clean(s: str, private, secrets) -> str:
    for sec in (env_secrets() if secrets is None else secrets):
        if sec in s:
            s = s.replace(sec, REDACTED)
    for pat in _SECRET_SHAPES:   # before the named fields: 'Authorization: Bearer <token>' loses the token, not the word Bearer
        s = pat.sub(REDACTED, s)
    s = _SECRET_FIELD.sub(lambda m: m.group(1) + m.group(2) + REDACTED, s)
    s = _LONG_RUN.sub(lambda m: REDACTED if _mixed(m.group(0)) else m.group(0), s)
    low = s.lower()
    for piece in private:
        if piece and piece.lower() in low:   # a whole word or phrase only: a short name never eats the middle of another word
            pat = (r"(?<!\w)" if piece[0].isalnum() else "") + re.escape(piece) + (r"(?!\w)" if piece[-1].isalnum() else "")
            s = re.sub(pat, PRIVATE, s, flags=re.I)
            low = s.lower()
    grams = grams_of(tuple(private))
    if grams:
        s = _drop_grams(s, grams)
    return s


@functools.lru_cache(maxsize=16)
def grams_of(private: tuple) -> frozenset:
    """Every run of GRAM words (lower case) in the run's client text."""
    out = set()
    for piece in private:
        w = [x.lower() for x in _WORD.findall(piece)]
        out.update(tuple(w[i:i + GRAM]) for i in range(len(w) - GRAM + 1))
    return frozenset(out)


def _drop_grams(s: str, grams: frozenset) -> str:
    """``s`` with each stretch of words that runs GRAM words or more of the client text replaced by PRIVATE."""
    words = list(_WORD.finditer(s))
    low = [m.group(0).lower() for m in words]
    hit = [False] * len(words)
    for i in range(len(words) - GRAM + 1):
        if tuple(low[i:i + GRAM]) in grams:
            hit[i:i + GRAM] = [True] * GRAM
    if not any(hit):
        return s
    out, at, i = [], 0, 0
    while i < len(words):
        if not hit[i]:
            i += 1
            continue
        j = i
        while j + 1 < len(words) and hit[j + 1]:
            j += 1
        out += [s[at:words[i].start()], PRIVATE]
        at, i = words[j].end(), j + 1
    out.append(s[at:])
    return "".join(out)


def _mixed(t: str) -> bool:
    return any(c.isupper() for c in t) and any(c.islower() for c in t) and any(c.isdigit() for c in t)


def _fmt(v) -> str:
    if isinstance(v, bool):
        return "true" if v else "false"
    if isinstance(v, float):
        t = f"{v:.4f}".rstrip("0").rstrip(".")
        return t if t not in ("", "-0") else "0"
    if isinstance(v, (list, tuple, set)):
        return ",".join(str(x) for x in v)
    return str(v)


def _quote(s: str) -> str:
    if s and not any(c in s for c in ' "=\\'):
        return s
    return '"' + s.replace("\\", "\\\\").replace('"', '\\"') + '"'


def format_line(run_id, event: str, fields: dict, private=(), secrets=None) -> str:
    """The one line: ``deck_run id=.. event=.. k=v ...``. A None value is left out; every value is scrubbed."""
    parts = [PREFIX, "id=" + _quote(_SPACE.sub(" ", str(run_id)).strip()[:MAX_VALUE]), "event=" + _quote(str(event))]   # the id: server.safe_name's
    for k, v in fields.items():
        if v is None:
            continue
        parts.append(f"{k}={_quote(scrub(_fmt(v), private, secrets))}")
    return " ".join(parts)


def _sink():
    """The process's own stdout. The server hands each building run's stdout to a buffer (server.capture); a log line goes past it."""
    out = sys.stdout
    real = getattr(out, "runlog_passthrough", None)
    return real() if callable(real) else out


def _write(line: str) -> None:
    with _LOCK:
        try:
            out = _sink()
            out.write(line + "\n")
            out.flush()
        except (OSError, ValueError):   # a closed stream never fails a build
            pass


def emit(run_id, event: str, private=(), **fields) -> str:
    """Write one line for ``run_id`` (from any thread: the deadline timer, the request thread). Returns the line."""
    line = format_line(run_id, event, fields, private)
    _write(line)
    return line


@contextlib.contextmanager
def bind(run_id, private=()):
    """The lines this thread writes belong to ``run_id`` for the block (a server segment). Reads the secret values once, here."""
    prev = getattr(_RUN, "run", None)
    _RUN.run = _Run(run_id, tuple(private), env_secrets())
    try:
        yield _RUN.run
    finally:
        _RUN.run = prev


def current() -> _Run | None:
    return getattr(_RUN, "run", None)


def elapsed() -> float | None:
    """Seconds since the run bound to this thread began (its wait for a slot included), or None."""
    r = current()
    return round(time.time() - r.t0, 1) if r else None


def _spend(usd) -> None:
    r = current()
    if r is not None:
        r.spent += _num(usd) or 0.0


def event(name: str, **fields) -> str | None:
    """One line for the run bound to this thread; nothing (None) when no run is bound (the CLI, a test of a module)."""
    r = current()
    if r is None:
        return None
    line = format_line(r.id, name, fields, r.private, r.secrets)
    _write(line)
    return line


def failed(e: BaseException, **fields) -> None:
    """A failure: ``event=failed`` with the exception's class and its message (scrubbed, cut), then its traceback, one line per frame."""
    event("failed", **{"class": type(e).__name__, "msg": _message(e), **fields})
    trace(e)


def _message(e: BaseException) -> str:
    if isinstance(e, SystemExit):
        return f"exit {e.code}"
    return str(getattr(e, "message", None) or e) or type(e).__name__


def trace(e: BaseException, limit: int = TRACE_FRAMES) -> None:
    """The innermost ``limit`` frames of ``e``'s traceback, one line each: where (the file's last two path parts and the line) and the
    function. No source lines and no locals: those may hold client text."""
    frames = traceback.extract_tb(e.__traceback__)[-limit:]
    for n, f in enumerate(frames):
        where = "/".join(f.filename.replace("\\", "/").split("/")[-2:])
        event("trace", n=n, at=f"{where}:{f.lineno}", fn=f.name)


# ── model calls (the server's live call wrapper) ─────────────────────────────────────────────────────────────────────
def call_start(stage: str, part: str | None = None) -> None:
    """A model call begins. The first call of a stage in this segment is the stage's start."""
    r = current()
    if r is None:
        return
    r.stage, r.part = stage, part
    if stage not in r.started:
        r.started.add(stage)
        event("stage_start", stage=stage)
    event("call_start", stage=stage, part=part)


def call_end(stage: str, usage: dict | None, part: str | None = None) -> None:
    """A model call answered: its seconds, cost, how many requests it took, and whether it was repaired or re-asked."""
    u = usage if isinstance(usage, dict) else {}
    _spend(u.get("usd"))
    calls = _int(u.get("calls"))
    reasked = u.get("reasked")
    event("call_end", stage=stage, part=part, secs=_num(u.get("secs")), usd=_num(u.get("usd")), calls=calls,
          retried=(calls - 1) if calls and calls > 1 else None, repaired=True if u.get("repaired") else None,
          reasked=(len(reasked) if isinstance(reasked, (list, tuple)) else True) if reasked else None,
          usd_estimated=True if u.get("usd_estimated") else None, model=u.get("model"))
    _clear()


def call_failed(stage: str, e: BaseException, part: str | None = None) -> None:
    """A model call gave no usable reply after every retry: the class, whether the last fault was the transport, and what it spent."""
    u = getattr(e, "usage", None) or {}
    _spend(u.get("usd"))
    event("call_failed", stage=stage, part=part, **{"class": type(e).__name__}, transient=bool(getattr(e, "transient", False)),
          usd=_num(u.get("usd")), calls=_int(u.get("calls")), msg=_message(e))
    _clear()


def _clear() -> None:
    r = current()
    if r is not None:
        r.stage = r.part = None


# ── the model layer's own lines (brief_llm prints its retry decisions to stderr; the server's capture hands each line here) ─────────
#: (pattern, event, why): the model layer's retry, link and give-up lines, as the engine prints them. A deck call runs on its stage's own
#: model alone (only_model; stage d never falls back, owner 2026-12-05), so "next link" there means that model's tries are spent:
#: ``model_link_failed``. ``model_fallback`` is only a real answer from another model.
_ENGINE_LINES = (
    (re.compile(r"same link again in (?P<wait>[\d.]+)s \((?P<n>\d+)/(?P<of>\d+)\)"), "model_retry", "transient"),
    (re.compile(r"retrying once with (?P<cap>\d+) tokens"), "model_retry", "cut_off"),
    (re.compile(r"unclean/unusable JSON; retrying once"), "model_retry", "unusable_json"),
    (re.compile(r"HTTP (?P<status>\d+) \(attempt (?P<n>\d+)/(?P<of>\d+)\)"), "model_retry", "http"),
    (re.compile(r"timeout/blip \(attempt (?P<n>\d+)/(?P<of>\d+)\)"), "model_retry", "timeout"),
    (re.compile(r"again at \d+ tokens; next link"), "model_link_failed", "cut_off"),
    (re.compile(r"rate-limited; cooling"), "model_link_failed", "rate_limited"),
    (re.compile(r"returned no text"), "model_link_failed", "no_text"),
    (re.compile(r"failed \((?P<cls>\w+)\); next link"), "model_link_failed", "error"),
    (re.compile(r"; next link"), "model_link_failed", "error"),
    (re.compile(r"a non-Claude link answered"), "model_fallback", "non_claude"),
    (re.compile(r"no provider in the chain returned usable JSON"), "model_gave_up", "no_answer"),
    (re.compile(r"^\[!\] (?P<file>[\w.]+) dropped, to be written again"), "stage_redo", "failed_check"),
)


def engine_line(line: str) -> str | None:
    """One line the engine printed while a run was building: a model-layer retry, fallback or give-up becomes a log line naming the
    stage under way; anything else is left in the run's own output. Returns the line written, if any."""
    r = current()
    if r is None or not line.startswith(("[i]", "[!]")):
        return None
    for pat, name, why in _ENGINE_LINES:
        m = pat.search(line)
        if m:
            g = {k: v for k, v in m.groupdict().items() if v is not None}
            return event(name, stage=r.stage, part=r.part, why=why, **g, msg=line[3:].strip())
    return None


class LineTap:
    """A text buffer that also hands each whole line written to it to ``engine_line`` (the server's capture of a run's stderr)."""

    def __init__(self, buf):
        self.buf, self._part = buf, ""

    def write(self, text):
        n = self.buf.write(text)
        if current() is not None:
            self._part += text
            *whole, self._part = self._part.split("\n")
            for ln in whole:
                engine_line(ln)
        return n

    def __getattr__(self, name):   # getvalue, flush ...: the buffer's
        return getattr(self.buf, name)


# ── report.json's stage rows ────────────────────────────────────────────────────────────────────────────────────────────
class StageRows(dict):
    """report.json's ``stages`` (run_deck's ``rep["stages"]``): a plain dict that also writes a line as each stage's row is set, so a
    stage's end (its seconds, cost and source) or its skip (with the reason in the person's words) is in the log as it happens."""

    def __setitem__(self, key, row):
        super().__setitem__(key, row)
        if current() is not None and isinstance(row, dict):
            stage_row(str(key), row)


def stage_row(stage: str, row: dict) -> None:
    src = str(row.get("source") or "")
    if src.startswith("skipped"):
        event("skipped", stage=stage, reason=row.get("reason") or src.removeprefix("skipped:").strip(), usd=_num(row.get("usd")))
        return
    if src == "recorded":   # replayed from its stage file: no time and no cost now; what it took when it was made is said apart
        event("stage_end", stage=stage, source=src, secs=0.0, usd=0.0, recorded_secs=_num(row.get("secs")), recorded_usd=_num(row.get("usd")))
        return
    event("stage_end", stage=stage, source=src or "engine", secs=_num(row.get("secs")), usd=_num(row.get("usd")),
          calls=_int(row.get("calls")), split=True if row.get("split") else None, model=row.get("model"))


def _num(v):
    try:
        return None if v is None else float(v)
    except (TypeError, ValueError):
        return None


def _int(v):
    try:
        return None if v is None else int(v)
    except (TypeError, ValueError):
        return None
