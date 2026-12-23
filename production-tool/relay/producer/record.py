"""The record of a run: a folder in the campaign holding record.jsonl, one event a line, in order, each on disk before
the next thing happens, and the pictures Claude was shown under files/.

It is also how a run carries on after a crash. Every paid or changing act has a key that is the same each time the run
is played, and an act whose outcome is recorded is read back, not done again. Money is counted here too: an amount held
for a call stays counted in full until an event settles it, so a call lost in a crash is never forgotten."""

from __future__ import annotations

import fcntl
import hashlib
import json
import os
import time
from collections.abc import Callable
from pathlib import Path


class Record:
    def __init__(self, folder: str | Path, clock: Callable[[], float] = time.time, write: bool = True):
        self.folder, self.clock = Path(folder), clock
        self.path = self.folder / "record.jsonl"
        self.events: list[dict] = []
        self._at: dict[tuple[str, str], dict] = {}
        self.amounts: dict[str, dict] = {}      # hold key -> {step, paid, usd}
        self.overrun: str | None = None         # something cost more than the most it said it could
        self._base, self._since, self._file = 0.0, None, None
        if write:
            self.folder.mkdir(parents=True, exist_ok=True, mode=0o700)
            self._file = os.fdopen(os.open(self.path, os.O_RDWR | os.O_CREAT, 0o600), "r+b")
            try:
                fcntl.flock(self._file, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except OSError:
                self._file.close()
                raise RuntimeError("This run is being worked on by another process.") from None
        self._load()

    def _load(self) -> None:
        raw = self.path.read_bytes()
        whole = raw[:raw.rfind(b"\n") + 1]      # a line cut off by a crash was never a fact
        for line in whole.splitlines():
            self._take(json.loads(line))
        if self._file:
            self._file.truncate(len(whole))
            self._file.seek(len(whole))

    def _take(self, e: dict) -> None:
        self.events.append(e)
        self._at[e["kind"], e["key"]] = e
        self._base = e["active"]
        if e["kind"] == "hold":
            self.amounts[e["key"]] = {"step": e["step"], "paid": e["paid"], "usd": e["usd"]}
        elif "settles" in e:
            held = self.amounts[e["settles"]]
            if e["usd"] > held["usd"] + 1e-9:
                self.overrun = e["settles"]
            held["usd"] = e["usd"]

    def close(self) -> None:
        if self._file:
            self._file.close()
            self._file = None

    def start_clock(self) -> None:
        """From here time counts as worked. The time a run waits for a person does not."""
        self._since = self.clock()

    @property
    def active(self) -> float:
        return self._base if self._since is None else self._base + max(0.0, self.clock() - self._since)

    def add(self, kind: str, key: str, **fields) -> dict:
        e = {"n": len(self.events), "at": self.clock(), "active": self.active, "kind": kind, "key": key, **fields}
        line = json.dumps(e, ensure_ascii=False, allow_nan=False)
        self._file.write(line.encode() + b"\n")
        self._file.flush()
        os.fsync(self._file.fileno())
        self._take(json.loads(line))
        if self._since is not None:
            self._since = self.clock()
        return self.events[-1]

    def get(self, kind: str, key: str) -> dict | None:
        return self._at.get((kind, key))

    def once(self, kind: str, key: str, make: Callable[[], dict]) -> tuple[dict, bool]:
        """The recorded event, or a new one from `make()`; and whether it is new."""
        e = self.get(kind, key)
        return (e, False) if e else (self.add(kind, key, **make()), True)

    def usd(self, step: str | None = None, paid: str | None = None) -> float:
        return sum(a["usd"] for a in self.amounts.values()
                   if (step is None or a["step"] == step) and (paid is None or a["paid"] == paid))

    def count(self, what: str, step: str | None = None) -> int:
        """Turns: answers of the model. Calls: tools asked for, refused ones too. An ask that failed or was lost is not a
        turn: it costs money and time, which have their own limits, and must not use up the steps the work needs."""
        kind = "reply" if what == "turns" else "result"
        return sum(e["kind"] == kind and step in (None, e["step"]) for e in self.events)

    def put(self, data: bytes) -> str:
        sha = hashlib.sha256(data).hexdigest()
        files = self.folder / "files"
        files.mkdir(exist_ok=True, mode=0o700)
        if not (files / sha).exists():
            part = files / f"{sha}.part"
            part.write_bytes(data)
            part.replace(files / sha)
        return sha

    def file(self, sha: str) -> bytes:
        return (self.folder / "files" / sha).read_bytes()

    def size(self, sha: str) -> int:
        return (self.folder / "files" / sha).stat().st_size

    # ── stop, from another process ──
    def ask_stop(self) -> None:
        (self.folder / "stop").touch()

    def stop_asked(self) -> bool:
        return (self.folder / "stop").exists()

    def clear_stop(self) -> None:
        (self.folder / "stop").unlink(missing_ok=True)


def digest(value) -> str:
    return hashlib.sha256(json.dumps(value, sort_keys=True, ensure_ascii=False).encode()).hexdigest()


def answer(folder: str | Path, key: str, *, by: str, yes: bool | None = None, text: str = "", shown: str | None = None,
           clock: Callable[[], float] = time.time) -> None:
    """A person's answer to what the run is waiting for. Our code calls this for a signed-in person; no tool can.
    An approval carries `shown`, the digest of exactly what they were shown."""
    if not (Path(folder) / "record.jsonl").exists():
        raise ValueError("There is no run in that folder.")
    r = Record(folder, clock)
    try:
        q = r.get("question", key)
        if q is None or r.get("answer", key):
            raise ValueError("The run is not waiting for that.")
        if not by.strip():
            raise ValueError("Say who answers.")
        if q["what"] == "approve":
            if not isinstance(yes, bool) or shown != q["digest"]:
                raise ValueError("An approval says yes or no to exactly what was shown.")
        elif not text.strip():
            raise ValueError("An answer needs words.")
        r.add("answer", key, by=by, yes=yes, text=text)
    finally:
        r.close()
