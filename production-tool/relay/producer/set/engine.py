"""The Set engine from Python: one Node process per run, over JSON lines (worker/main.ts). It is started on the first
call and again after it dies or hangs; the workspace then reads back whether the last change was kept (applied(key))
before anything is tried again.

The worker is one bundled file built from production-tool/set-engine and web/src/set at the commit it is built from
(set-engine/scripts/producer-worker.mjs). Its sha256 goes into the run's fingerprint (Run made_of), so a run never
carries on under another engine. PRODUCER_SET_WORKER names a bundle built elsewhere (the run image's)."""

from __future__ import annotations

import hashlib
import json
import os
import queue
import shutil
import subprocess
import threading
from pathlib import Path

PT = Path(__file__).resolve().parents[3]            # production-tool/
BUNDLER = PT / "set-engine" / "scripts" / "producer-worker.mjs"
DEFAULT = Path(__file__).resolve().parent / "worker" / "dist" / "worker.mjs"


class EngineError(Exception):
    """The worker failed, died or did not answer in time. Its words are ours, never a client's."""


def node() -> str | None:
    return os.environ.get("PRODUCER_NODE") or shutil.which("node")


def bundle(out: Path = DEFAULT, *, fresh: bool = False) -> Path:
    """The worker bundle: PRODUCER_SET_WORKER, else the default, built when it is missing (or `fresh`)."""
    if named := os.environ.get("PRODUCER_SET_WORKER"):
        return Path(named)
    if out.exists() and not fresh:
        return out
    exe = node()
    if not exe:
        raise EngineError("Node is not installed, so the Set engine cannot run.")
    if not (PT / "set-engine" / "node_modules" / "vite").exists():
        raise EngineError("The Set engine's packages are not installed: run npm ci in production-tool/set-engine.")
    done = subprocess.run([exe, str(BUNDLER), str(out)], capture_output=True, text=True, timeout=300)
    if done.returncode != 0 or not out.exists():
        raise EngineError(f"The Set engine could not be bundled: {done.stderr.strip()[-400:]}")
    return out


def sha(path: Path) -> str:
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


class Engine:
    """Calls into the worker, one at a time (reads run side by side in threads: they queue here)."""

    def __init__(self, path: Path, *, timeout: float = 60.0, exe: str | None = None):
        self.path, self.timeout, self.exe = Path(path), timeout, exe or node()
        if not self.exe:
            raise EngineError("Node is not installed, so the Set engine cannot run.")
        self.sha = sha(self.path)
        self._lock = threading.Lock()
        self._proc: subprocess.Popen | None = None
        self._lines: queue.Queue = queue.Queue()
        self._n = 0
        self.starts = 0

    def _start(self) -> None:
        self._proc = subprocess.Popen([self.exe, str(self.path)], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                      stderr=subprocess.DEVNULL, text=True, encoding="utf-8", bufsize=1)
        self.starts += 1
        lines, proc = queue.Queue(), self._proc
        self._lines = lines

        def read():
            for line in proc.stdout:
                lines.put(line)
            lines.put(None)
        threading.Thread(target=read, daemon=True).start()

    def _kill(self) -> None:
        if self._proc:
            self._proc.kill()
            self._proc.wait()
            self._proc = None

    def call(self, op: str, **args):
        with self._lock:
            if self._proc is None or self._proc.poll() is not None:
                self._start()
            self._n += 1
            n = self._n
            try:
                self._proc.stdin.write(json.dumps({"id": n, "op": op, **args}, ensure_ascii=False, allow_nan=False) + "\n")
                self._proc.stdin.flush()
            except (BrokenPipeError, OSError):
                self._kill()
                raise EngineError("The Set engine stopped.") from None
            while True:
                try:
                    line = self._lines.get(timeout=self.timeout)
                except queue.Empty:
                    self._kill()
                    raise EngineError(f"The Set engine did not answer in {self.timeout:g} seconds.") from None
                if line is None:
                    self._kill()
                    raise EngineError("The Set engine stopped.")
                try:
                    m = json.loads(line)
                except ValueError:
                    continue        # not ours (a stray print from a library)
                if m.get("id") == n:
                    break
        if not m.get("ok"):
            raise EngineError(f"The Set engine failed: {str(m.get('error'))[:300]}")
        return m["value"]

    def close(self) -> None:
        with self._lock:
            if self._proc:
                try:
                    self._proc.stdin.close()
                    self._proc.wait(timeout=5)
                except (OSError, subprocess.TimeoutExpired):
                    self._kill()
                self._proc = None
