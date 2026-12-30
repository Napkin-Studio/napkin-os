#!/usr/bin/env python3
"""Guard: no reader treats a Confidential mark (or a legacy `model: false`) as "do not send to a model".

The rule (Shrey, #369; split by Sai for Shrey, 2026-11-29, features/confidential-means-napkin-never-sees.clan):
Confidential keeps a part out of Napkin's own RAG, knowledge layers, training, evals and goldens. Bedrock and
Runway may take it. A classify licence carries `no_rag`, `no_layers`, `no_training`, `no_evals`; each sink reads
its own flag. `model` is recorded as the person gave it and gates nothing; a legacy `model: false` reads as all
four exclusions.

Two checks:

1. Static. Code under crates/, engine/, server/, app/, production-tool/, layers-service/ and mock-* that reads a
   licence's `model` flag, or calls the removed `model_false`, fails, unless the file is on ALLOWED, where the only
   reading is the legacy normalisation (model:false -> all four exclusions).
2. Semantic. The Python readings (server/napkin/marks.py, engine/rag/exclusions.py, engine/deck/inputs.py) are run
   over one table of marks, legacy ones included, and must agree with it and with each other. The SDK's
   Licence::stated runs the same table in crates/clan-sdk/src/decision.rs tests.

Exit 0 when clean; 1 with the offending file:line otherwise. Run from anywhere:
    python3 scripts/check-confidential-policy.py
"""
from __future__ import annotations

import importlib.util
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
AREAS = ("crates", "engine", "server", "app", "production-tool", "layers-service", "mock-agent", "mock-backend",
         "mock-middleware")
SUFFIXES = {".py", ".rs", ".ts", ".tsx", ".js", ".mjs", ".html"}
SKIP_PARTS = {"node_modules", ".git", "target", "dist", "build", ".venv", "__pycache__", "_index_v3", "packs_dist"}

# Files whose only reading of a licence's `model` flag is the legacy normalisation, with why.
ALLOWED = {
    "crates/clan-sdk/src/decision.rs": "Licence::stated: legacy model:false -> all four exclusions",
    "crates/clan-sdk/src/extract.rs": "tests build legacy model:false marks and assert they are not hidden",
    "crates/clan-sdk/tests/extract_upstream.rs": "tests: legacy model:false is still sent to the model",
    "crates/napkin-host/src/ops/review.rs": "Classify::parse records model as given; exclusions via Licence::exclusions",
    "crates/napkin-host/tests/review.rs": "tests: an older body with model:false writes all four exclusions",
    "crates/napkin-host/tests/middleware.rs": "tests: a classify mark records model and export as given",
    "server/napkin/marks.py": "stated(): legacy model:false -> all four exclusions",
    "engine/rag/exclusions.py": "of_licence(): legacy model:false -> all four exclusions",
    "engine/deck/inputs.py": "_any_exclusion(): legacy model:false is Confidential (provenance only)",
    "app/templates/shared/clan-fields.html": "confExclusions(): legacy model:false -> all four (display only)",
    "app/templates/campaign-research/index.html": "the classify flag reads the same legacy rule (display only)",
    "scripts/check-confidential-policy.py": "this guard",
    "server/tests/test_marks.py": "the guard's own test writes offending fixtures",
}

# A licence's model flag being read (Python, JS, Rust), or the removed withholding helper.
READS = [
    re.compile(r"""\bmodel_false\s*\("""),
    re.compile(r"""\b(?:lic|licence|license)\s*\.\s*get\(\s*['"]model['"]"""),
    re.compile(r"""\b(?:lic|licence|license)\s*\[\s*['"]model['"]\s*\]"""),
    re.compile(r"""\.licence\s*\.\s*model\b"""),
    re.compile(r"""\blicence\s*\.\s*model\b"""),
    re.compile(r"""\bL\.model\b"""),
]
# Words that say a mark keeps something from a model: in code or comments, outside the allowed files.
SAYS = re.compile(r"""(?:model:\s*false|model=False|"model":\s*false).{0,120}(?:never (?:sent|goes)|not sent|withh[eo]ld|not for (?:models|agents)|no agent (?:may )?reads?)""",
                  re.I)


# A line that records the old rule as history ("Until 2026-11-29 ...", "withdrawn") is not a reader.
HISTORY = re.compile(r"\b(?:until|withdrawn|no longer|used to|was the rule|old rule|earlier rule)\b", re.I)


def static_findings() -> list[str]:
    out = []
    for area in AREAS:
        base = ROOT / area
        if not base.exists():
            continue
        for path in base.rglob("*"):
            if path.suffix not in SUFFIXES or not path.is_file():
                continue
            if any(part in SKIP_PARTS for part in path.parts):
                continue
            rel = path.relative_to(ROOT).as_posix()
            if rel in ALLOWED or rel.endswith(".gen.ts"):
                continue
            try:
                text = path.read_text(encoding="utf-8")
            except (OSError, UnicodeError):
                continue
            if "model" not in text:
                continue
            for n, line in enumerate(text.splitlines(), 1):
                if any(p.search(line) for p in READS) and _about_marks(text):
                    out.append(f"{rel}:{n}: reads a licence's model flag: {line.strip()[:140]}")
                elif SAYS.search(line) and not HISTORY.search(line):
                    out.append(f"{rel}:{n}: says model:false keeps a part from a model: {line.strip()[:140]}")
    return out


def _about_marks(text: str) -> bool:
    """A model-flag read only matters in a file that handles classify marks (provider/model names do not)."""
    return "classify" in text or "licence" in text or "confidential" in text.lower()


# --------------------------------------------------------------------------------------- semantic

# (licence, expected {rag, layers, training, evals}); legacy shapes first.
TABLE = [
    ({"model": False, "export": True, "corpus": False}, (True, True, True, True)),
    ({"model": False}, (True, True, True, True)),
    ({"model": True, "export": False, "corpus": False}, (True, False, False, False)),
    ({"model": True, "export": True, "corpus": True}, (False, False, False, False)),
    ({}, (False, False, False, False)),
    ({"model": True, "export": True, "corpus": False, "no_rag": True, "no_layers": True, "no_training": True,
      "no_evals": True}, (True, True, True, True)),
    ({"model": True, "no_layers": True}, (False, True, False, False)),
    ({"model": True, "corpus": False, "no_layers": True}, (True, True, False, False)),
    ({"model": False, "no_evals": True}, (False, False, False, True)),
    ({"no_rag": False, "no_layers": False, "no_training": False, "no_evals": False, "corpus": True},
     (False, False, False, False)),
]
SINKS = ("rag", "layers", "training", "evals")


def _load(name: str, rel: str):
    spec = importlib.util.spec_from_file_location(name, ROOT / rel)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def semantic_findings() -> list[str]:
    out = []
    server = _load("_server_marks", "server/napkin/marks.py")
    engine = _load("_engine_exclusions", "engine/rag/exclusions.py")
    deck_src = (ROOT / "engine/deck/inputs.py").read_text(encoding="utf-8")
    m = re.search(r"^def _any_exclusion\(licence\) -> bool:\n(?:    .*\n|\n)+?(?=^\S)", deck_src, re.M)
    deck_ns: dict = {}
    if m:
        exec(compile(m.group(0), "engine/deck/inputs.py:_any_exclusion", "exec"), deck_ns)
    else:
        out.append("engine/deck/inputs.py: _any_exclusion is gone; the guard cannot check the deck's reading")
    for lic, want in TABLE:
        want_d = dict(zip(SINKS, want))
        got_s = server.exclusions(lic)
        got_e = engine.of_licence(lic)
        if got_s != want_d:
            out.append(f"server/napkin/marks.py: {lic} -> {got_s}, want {want_d}")
        if got_e != want_d:
            out.append(f"engine/rag/exclusions.py: {lic} -> {got_e}, want {want_d}")
        if deck_ns and deck_ns["_any_exclusion"](lic) != any(want):
            out.append(f"engine/deck/inputs.py _any_exclusion: {lic} -> {not any(want)}, want {any(want)}")
    # a legacy model:false mark leaves the part sendable: nothing in the readings speaks of models
    if hasattr(server, "model_allowed") or hasattr(engine, "model_allowed"):
        out.append("a reading grew a model gate (model_allowed): Confidential never gates a model call")
    return out


def main() -> int:
    bad = static_findings() + semantic_findings()
    if bad:
        print("Confidential policy guard failed (features/confidential-means-napkin-never-sees.clan):", file=sys.stderr)
        print("\n".join(bad), file=sys.stderr)
        return 1
    print("Confidential policy guard passed")
    return 0


if __name__ == "__main__":
    sys.exit(main())
