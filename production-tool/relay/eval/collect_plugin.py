"""A pytest plugin: keeps every request the app's own tests put to a model port, before the test's stand-in answers it
(eval/collect.py runs it). Nothing here calls a model, and a request it cannot keep never fails a test."""

from __future__ import annotations

import base64
import copy
import functools
import importlib
import json
import os
import threading
from pathlib import Path

LOCK = threading.Lock()
BIGGEST = 3_000_000
# Classes that hold a port the tests replace whole, so their calls never reach ModelPort.
HOLDERS = (("cutdowns", "ModelCutter"), ("docread", "DocReader"), ("editplan", "EditPlanner"), ("mediaread", "MediaLook"),
           ("writer", "ModelWriter"), ("sounddirector", "SoundDirector"))


def keep(tool: str, job: str, system, user, schema, kw: dict) -> None:
    try:
        if isinstance(user, list):  # content blocks: a picture beside the words (Ideation's captions)
            kw = {**kw, "images": [b["source"] for b in user if b["type"] in ("image", "document")]}
            user = "\n".join(b["text"] for b in user if b["type"] == "text")
        images = [{"media_type": i["media_type"], "data": i["data"] if isinstance(i["data"], str) else base64.b64encode(i["data"]).decode()}
                  for i in kw.get("images") or []]
        line = json.dumps({"tool": tool, "job": job, "system": system, "user": user, "schema": schema, "images": images,
                           "max_tokens": kw.get("max_tokens"), "model": kw.get("model"), "effort": kw.get("effort"),
                           "test": os.environ.get("PYTEST_CURRENT_TEST", "")}, ensure_ascii=False)
        if len(line) <= BIGGEST and isinstance(system, str) and isinstance(user, str) and user:
            with LOCK, (Path(os.environ["COMPARE_KEEP"]) / f"{tool}.{os.getpid()}.jsonl").open("a") as f:
                f.write(line + "\n")
    except (OSError, TypeError, ValueError, KeyError):
        pass


def _asked(job: str, payload) -> str:
    """The user turn as ModelPort writes it."""
    return f"Task: {job}\n\n<input>\n{json.dumps(payload, ensure_ascii=False, separators=(',', ':'))}\n</input>"


def _ports(module: str, tool: str) -> None:
    cls = importlib.import_module(module).ModelPort
    was = cls.call

    @functools.wraps(was)
    def call(self, purpose, system, payload, schema, *a, **kw):
        keep(tool, purpose, system, _asked(purpose, payload), schema, kw)
        return was(self, purpose, system, payload, schema, *a, **kw)
    cls.call = call


class Kept:
    """A test's port, with each call noted on its way through."""

    def __init__(self, port):
        self.__dict__["_port"] = port

    def __getattr__(self, name):
        if name.startswith("__") or name == "_port":
            raise AttributeError(name)
        return getattr(self._port, name)

    def __copy__(self):
        return Kept(copy.copy(self._port))

    def __setattr__(self, name, value):
        setattr(self._port, name, value)

    def call(self, purpose, system, payload, schema, *a, **kw):
        keep("production", purpose, system, _asked(purpose, payload), schema, kw)
        return self._port.call(purpose, system, payload, schema, *a, **kw)


def _holder(module: str, name: str) -> None:
    cls = getattr(importlib.import_module(module), name)
    was = cls.__init__

    @functools.wraps(was)
    def init(self, port, *a, **kw):
        was(self, port, *a, **kw)
        if port is not None and getattr(self, "port", None) is port:
            self.port = Kept(port)
    cls.__init__ = init


def _stages() -> None:
    llm = importlib.import_module("territory.llm")
    for cls in [c for n, c in vars(llm).items() if isinstance(c, type) and "__call__" in vars(c) and n != "LiveLLM"]:
        was = cls.__call__

        def call(self, stage, system, user, _was=was):
            keep("ideation", stage, system, user, None, {"model": llm.STAGE_MODEL.get(stage), "effort": llm.EFFORT})
            return _was(self, stage, system, user)
        cls.__call__ = call


def pytest_configure(config) -> None:
    for patch, args in ((_ports, ("director.model", "production")), (_ports, ("napkin.model", "brief")), (_stages, ()),
                        *((_holder, h) for h in HOLDERS)):
        try:
            patch(*args)
        except (ImportError, AttributeError):
            pass  # that tool is not in this test run
