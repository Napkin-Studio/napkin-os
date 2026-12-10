"""The run's two views of what it is doing.

  <run-dir>/run.log   the record: every stage, every URL and score, every retry,
                      wait and error with its traceback, from every start of
                      the run (it is appended to, never rewritten). DEBUG and up.
                      Read this to find out what happened after a failure.
  the terminal        the live view: what stage the run is in and what it is doing
                      now (INFO and up from the seed and the web research), above
                      the progress bar (progress.py).

Code logs with `log` (napkin.seed.*) or the web research's own logger. Detail the
live view should not carry goes at DEBUG. A record can opt out of the live view
with extra={"live": False}. `unit()` tags every record made inside it with the
leaf and lens being worked on, so four workers' lines stay apart.
"""

from __future__ import annotations

import logging
import os
import platform
import re
import subprocess
import sys
import threading
import time
from contextlib import contextmanager
from pathlib import Path

log = logging.getLogger("napkin.seed")

LIVE_FROM = ("napkin.seed", "napkin.websearch")
SECRET = re.compile(r"KEY|SECRET|TOKEN|PASSWORD|DSN", re.I)
FORMAT = "%(asctime)s.%(msecs)03d %(levelname)-7s %(threadName)-14s %(unit)s%(message)s"

_here = threading.local()
_installed: list[tuple[logging.Logger, logging.Handler]] = []


@contextmanager
def unit(leaf: str, lens: str):
    _here.tag = f"{leaf} / {lens}"
    try:
        yield
    finally:
        _here.tag = ""


class _Tag(logging.Filter):
    def filter(self, record: logging.LogRecord) -> bool:
        tag = getattr(_here, "tag", "")
        record.unit = f"[{tag}] " if tag else ""
        return True


class _Live(logging.Handler):
    """INFO and up from the seed and the web research, to the screen."""

    def __init__(self, say):
        super().__init__(logging.INFO)
        self.say = say

    def emit(self, record: logging.LogRecord) -> None:
        if not record.name.startswith(LIVE_FROM) or getattr(record, "live", True) is False:
            return
        try:
            mark = "!! " if record.levelno >= logging.WARNING else ""
            self.say(f"{time.strftime('%H:%M:%S', time.localtime(record.created))}  {record.unit}{mark}"
                     f"{record.getMessage()}")
        except Exception:  # noqa: BLE001 - the live view never breaks a run
            self.handleError(record)


def mask_dsn(text: str) -> str:
    return re.sub(r"(://[^:/@\s]+:)[^@\s]+@", r"\1***@", text)


def _git() -> str:
    try:
        root = Path(__file__).resolve().parents[3]
        head = subprocess.run(["git", "-C", str(root), "rev-parse", "--short", "HEAD"],
                              capture_output=True, text=True, timeout=5).stdout.strip()
        dirty = subprocess.run(["git", "-C", str(root), "status", "--porcelain"],
                               capture_output=True, text=True, timeout=5).stdout.strip()
        return f"{head}{' (uncommitted changes)' if dirty else ''}"
    except Exception:  # noqa: BLE001
        return "unknown"


def _attach(logger: logging.Logger, handler: logging.Handler, level: int) -> None:
    handler.addFilter(_Tag())
    logger.addHandler(handler)
    logger.setLevel(min(level, logger.level or level))
    _installed.append((logger, handler))


def setup(run_dir: Path, argv: list[str], say) -> Path:
    """Start the record in <run-dir>/run.log and the live view through `say`."""
    path = Path(run_dir) / "run.log"
    path.parent.mkdir(parents=True, exist_ok=True)
    fh = logging.FileHandler(path, mode="a", encoding="utf-8")
    fh.setLevel(logging.DEBUG)
    fh.setFormatter(logging.Formatter(FORMAT, datefmt="%Y-%m-%d %H:%M:%S"))
    live = _Live(say)
    live.setFormatter(logging.Formatter("%(message)s"))
    _attach(logging.getLogger("napkin"), fh, logging.DEBUG)
    _attach(logging.getLogger("napkin"), live, logging.INFO)
    _attach(logging.getLogger("httpx"), fh, logging.INFO)       # every request, its URL and status
    hook(log)
    env = {k: ("***" if SECRET.search(k) else v) for k, v in sorted(os.environ.items()) if k.startswith("NAPKIN_")}
    log.info("=== run started: %s", mask_dsn(" ".join(argv)), extra={"live": False})
    log.info("code %s, python %s on %s, pid %s, log %s", _git(), platform.python_version(), platform.node(),
             os.getpid(), path, extra={"live": False})
    log.info("environment %s", env, extra={"live": False})
    return path


def hook(logger: logging.Logger) -> None:
    """An uncaught error, in any thread, goes in the record with its traceback."""
    def main_thread(kind, exc, tb):
        logger.critical("run crashed: %s: %s", kind.__name__, exc, exc_info=(kind, exc, tb))
        sys.__excepthook__(kind, exc, tb)

    def other_thread(args):
        logger.critical("thread %s crashed: %s", args.thread.name if args.thread else "?", args.exc_value,
                        exc_info=(args.exc_type, args.exc_value, args.exc_traceback))

    sys.excepthook = main_thread
    threading.excepthook = other_thread


def close() -> None:
    for logger, handler in _installed:
        logger.removeHandler(handler)
        handler.close()
    _installed.clear()
    sys.excepthook = sys.__excepthook__
    threading.excepthook = threading.__excepthook__
