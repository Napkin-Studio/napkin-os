"""UAT 2026-12-10: the engine wrote a block basis ("fact") the host's deck schema does not allow, and the web app refused every investor
deck. Every basis literal the engine's code writes must be one the host schema (app/templates/deck-maker/schema.json) accepts."""
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
SCHEMA = json.loads((ROOT / "app" / "templates" / "deck-maker" / "schema.json").read_text())


def _basis_enums(node, out):
    if isinstance(node, dict):
        b = (node.get("properties") or {}).get("basis")
        if isinstance(b, dict) and isinstance(b.get("enum"), list):
            out.update(b["enum"])
        for v in node.values():
            _basis_enums(v, out)
    elif isinstance(node, list):
        for v in node:
            _basis_enums(v, out)
    return out


def test_every_basis_the_engine_writes_is_one_the_host_schema_allows():
    allowed = _basis_enums(SCHEMA, set())
    allowed.add("document")   # intake's supplied material: slides[].supplied.basis is a free string in the schema, not the block enum
    assert "sourced" in allowed
    written = {}
    for f in (ROOT / "engine" / "deck").glob("*.py"):
        for m in re.finditer(r"""["']basis["']\s*:\s*["']([a-z_]+)["']""", f.read_text()):
            written.setdefault(m.group(1), f.name)
    bad = {b: f for b, f in written.items() if b not in allowed}
    assert not bad, f"basis values the host schema refuses: {bad} (allowed: {sorted(allowed)})"
