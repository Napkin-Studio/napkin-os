"""What a person watching a seeding run sees: a bar, and one line per finished unit.

Everything goes to stderr, so stdout stays the JSON lines the run already prints.
On a terminal the bar is redrawn in place once a second and each finished unit
prints a line above it. Anywhere else (a file, a pipe) there is no redrawing:
unit lines print as they finish, and the bar prints as a plain line every
minute. The bar also says when the run is paused, waiting out a limit or
stopping, once for each change.

    [facts  12/144] finance.banking / market_structure  facts written  8 pages (3 chosen) ...
    facts [#####-----]  12/144   8%  elapsed 14m  eta ~2h  running 4  model 31 calls, 80k in / 22k out
"""

from __future__ import annotations

import sys
import threading
import time

from .runlog import log

BAR = 28
PLAIN_EVERY = 60.0


def _span(seconds: float) -> str:
    s = int(seconds)
    if s < 90:
        return f"{s}s"
    if s < 5400:
        return f"{s // 60}m"
    return f"{s // 3600}h{(s % 3600) // 60:02d}m"


def _count(n: int) -> str:
    return f"{n / 1_000_000:.1f}M" if n >= 1_000_000 else f"{n / 1000:.0f}k" if n >= 10_000 else str(n)


class Progress:
    def __init__(self, control, usage=None, out=None):
        self.control, self.usage = control, usage
        self.out = out or sys.stderr
        self.tty = bool(getattr(self.out, "isatty", lambda: False)())
        self._lock = threading.Lock()
        self._running: dict[str, float] = {}
        self._stop = threading.Event()
        self._thread = None
        self.cost = None                     # a callable giving what Claude has cost so far, when Claude is used
        self._phase, self._total, self._done, self._fresh = "", 0, 0, 0
        self._t0 = time.monotonic()
        self._last_plain = 0.0
        self._shown_state = None

    # -- phases and units ---------------------------------------------------------
    def phase(self, name: str, total: int):
        with self._lock:
            self._phase, self._total, self._done, self._fresh = name, total, 0, 0
            self._t0 = time.monotonic()
            self._say(f"== {name}: {total} units ==")
        log.info("== phase %s: %s units ==", name, total, extra={"live": False})

    def say(self, text: str):
        """A line above the bar, from anywhere (the live log handler uses it)."""
        with self._lock:
            self._say(text)

    def begin(self, leaf: str, lens: str):
        with self._lock:
            self._running[f"{leaf} / {lens}"] = time.monotonic()

    def finish(self, row: dict):
        with self._lock:
            self._running.pop(f"{row['leaf']} / {row['lens']}", None)
            self._done += 1
            if row.get("cell") == "skipped (fresh)":
                self._fresh += 1
            line = self._unit_line(row)
            self._say(line)
        log.info(line, extra={"live": False})

    def _unit_line(self, row: dict) -> str:
        cell = str(row.get("cell") or "")
        if row.get("left_for_next_run"):
            outcome = "left for next run" + (f" ({row['error']})" if row.get("error") else "")
        elif row.get("error"):
            outcome = f"FAILED: {row['error']}"
        else:
            outcome = cell or "done"
        head = f"[{self._phase} {self._done:>{len(str(self._total))}}/{self._total}] {row['leaf']} / {row['lens']}  {outcome}"
        if cell == "skipped (fresh)" or cell.startswith("stopped"):
            return head
        parts = [f"searches {row.get('searches', 0)}", f"sources {row.get('sources', 0)}",
                 f"read {row.get('verified_sources', 0)}",
                 f"passages {row.get('passages_kept', 0)} kept/{row.get('passages_dropped', 0)} dropped",
                 f"facts {row.get('facts_proposed', 0)}"]
        laya = row.get("laya")
        if laya and laya.get("pages"):
            parts.append(f"laya {len(laya['pages'])} pages ({sum(1 for p in laya['pages'] if p.get('chosen'))} chosen)")
        parts.append(f"{row.get('seconds', 0)}s")
        line = f"{head}  " + "  ".join(parts)
        if row.get("phase") == "facts" and not row.get("error") and not row.get("sources"):
            line += "  <- no sources"
        return line

    # -- drawing ------------------------------------------------------------------
    def _bar(self) -> str:
        total = max(self._total, 1)
        frac = min(self._done / total, 1.0)
        fill = int(BAR * frac)
        elapsed = time.monotonic() - self._t0
        worked = self._done - self._fresh
        eta = "eta ?" if worked < 3 or elapsed < 30 else f"eta ~{_span((self._total - self._done) * elapsed / worked)}"
        line = (f"{self._phase or 'starting'} [{'#' * fill}{'-' * (BAR - fill)}] {self._done}/{self._total}"
                f" {frac:4.0%}  elapsed {_span(elapsed)}  {eta}  running {len(self._running)}")
        held = self.control.state()
        if held["stopping"]:
            line += "  [STOPPING]"
        elif held["paused"]:
            line += "  [PAUSED]"
        elif held["waiting_seconds"]:
            line += f"  [WAITING {_span(held['waiting_seconds'])}]"
        if self.cost:
            line += f"  claude ${self.cost():.2f}"
        if self.usage is not None and self.usage.calls:
            line += (f"  model {self.usage.calls} calls, {_count(self.usage.input_tokens)} in"
                     f" / {_count(self.usage.output_tokens)} out")
        return line

    def _say(self, text: str):
        """One line above the bar. Caller holds the lock."""
        if self.tty:
            self.out.write("\r\033[K" + text + "\n" + self._bar())
        else:
            self.out.write(text + "\n")
        self.out.flush()

    def _state_line(self) -> str | None:
        s = self.control.state()
        if s["stopping"]:
            return "stopping: in-flight units finish, then the run exits; run the same command to resume"
        if s["paused"]:
            return "paused: remove the PAUSE file to go on"
        if s["waiting_seconds"]:
            return f"waiting {_span(s['waiting_seconds'])}: {s['waiting_because']}"
        return None

    def _state_key(self) -> str | None:
        """What the run is waiting for, without the countdown, so a change is announced once."""
        s = self.control.state()
        return "stopping" if s["stopping"] else "paused" if s["paused"] else \
            f"waiting: {s['waiting_because']}" if s["waiting_seconds"] else None

    def _tick(self):
        while not self._stop.wait(1.0):
            moved = False
            with self._lock:
                state = self._state_key()
                if state != self._shown_state:
                    self._shown_state, moved = state, True
                    text = self._state_line()
                    self._say(text or "running again")
                if self.tty:
                    self.out.write("\r\033[K" + self._bar())
                    self.out.flush()
                elif time.monotonic() - self._last_plain >= PLAIN_EVERY:
                    self._last_plain = time.monotonic()
                    self.out.write(self._bar() + "\n")
                    self.out.flush()
            if moved:
                log.warning(text or "running again", extra={"live": False})

    def start(self):
        self._thread = threading.Thread(target=self._tick, daemon=True)
        self._thread.start()

    def close(self):
        self._stop.set()
        if self._thread:
            self._thread.join(timeout=2)
        with self._lock:
            self.out.write(("\r\033[K" if self.tty else "") + self._bar() + "\n")
            self.out.flush()
