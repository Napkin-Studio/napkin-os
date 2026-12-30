"""Config and secrets with short caches, shared by the Lambda and the dev server."""

from __future__ import annotations

import json
import logging
import os
import threading
import time

from audio import SOUND_OPS
from contracts import Contracts
from contracts_dir import contracts_dir

log = logging.getLogger("relay")

CONFIG_TTL_S = 30
SECRETS_TTL_S = 300

# config.json names only what differs from these (features/config-defaults.clan). They are the schema's
# own defaults, which the web reads too (web/src/contracts/load.ts withDefaults), so the two cannot differ.
_SCHEMA = json.loads((contracts_dir() / "config.schema.json").read_text())["properties"]
DEFAULT_ROUTING: dict[str, list[str]] = _SCHEMA["routing"]["default"]
DEFAULT_FLAGS: dict[str, bool] = {k: v["default"] for k, v in _SCHEMA["flags"]["properties"].items()}
OPS: list[str] = json.loads((contracts_dir() / "common.schema.json").read_text())["$defs"]["op"]["enum"]
# Where an op goes that neither the file nor the default table names: Runway, the only provider.
DEFAULT_PROVIDER = "runway"


def with_defaults(cfg: dict) -> dict:
    """The config as the relay reads it: every op routed (the file's entry, else the default table's, else
    Runway) and every flag set (the file's, else its default). The director block stays as written: the
    director fills its own prompt and model defaults (director/claude.py)."""
    routing = cfg.get("routing") or {}

    def routed(op: str) -> list[str]:
        if op not in SOUND_OPS:
            return list(routing.get(op, DEFAULT_ROUTING.get(op, [DEFAULT_PROVIDER])))
        # No sound ever goes to Runway (owner, 2026-12-23), whatever a file already deployed says or leaves out.
        return [p for p in routing.get(op, DEFAULT_ROUTING.get(op, [])) if p != DEFAULT_PROVIDER]

    return {
        **cfg,
        "routing": {op: routed(op) for op in OPS},
        "flags": {**DEFAULT_FLAGS, **(cfg.get("flags") or {})},
        "director": dict(cfg.get("director") or {}),
    }


class CachedConfig:
    """config.json, re-read every 30 s and validated against config.schema.json.
    A bad upload keeps the last good config (and logs loudly) instead of
    breaking every job."""

    def __init__(self, load, contracts: Contracts, ttl: float = CONFIG_TTL_S, clock=time.monotonic):
        self.load, self.contracts, self.ttl, self.clock = load, contracts, ttl, clock
        self.value: dict | None = None
        self.at = -1e9
        self.lock = threading.Lock()

    def __call__(self) -> dict:
        with self.lock:
            if self.value is None or self.clock() - self.at > self.ttl:
                try:
                    cfg = self.load()
                    errors = self.contracts.errors("config.schema.json", cfg)
                    if errors:
                        raise ValueError(f"config.json does not match its schema: {errors[0]}")
                    self.value = cfg
                except Exception:
                    log.exception("config.json could not be loaded; keeping the last good one")
                    if self.value is None:
                        raise
                self.at = self.clock()
            return self.value


class EnvSecrets:
    """Provider keys into the environment. On Lambda, SECRET_ARNS ({"NAME": "arn", ...})
    names Secrets Manager entries that are copied into os.environ (at most every 5 minutes),
    so the adapters can read RUNWAY_API_KEY from it."""

    def __init__(self, sm_client=None, clock=time.monotonic):
        self.sm, self.clock = sm_client, clock
        self.at = -1e9
        self.lock = threading.Lock()

    def refresh(self) -> None:
        arns = json.loads(os.environ.get("SECRET_ARNS") or "{}")
        if not arns:
            return
        if self.sm is None:
            import boto3

            self.sm = boto3.client("secretsmanager")
        for name, arn in arns.items():
            try:
                value = self.sm.get_secret_value(SecretId=arn).get("SecretString", "")
            except Exception:
                log.exception("secret %s could not be read", name)
                continue
            if value and value != "PLACEHOLDER":
                os.environ[name] = value

    def __call__(self) -> None:
        with self.lock:
            if self.clock() - self.at > SECRETS_TTL_S:
                self.refresh()
                self.at = self.clock()
