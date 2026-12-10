"""Compare category corpora built different ways: the Aurora one (Claude on the API), the Spark one (gpt-oss) and
the Claude Code one. Each is read from a database or from a JSON export of one, for the same leaves.

    # 1. an export of a corpus (works on any napkin_category database, Aurora included, over a tunnel):
    uv run python -m napkin.seed.compare export --dsn postgresql://... --leaves alcohol.irish_whiskey --out spark.json
    # 2. the comparison: coverage, agreement, sources, cells, cost, and a blind sheet to mark by hand
    uv run python -m napkin.seed.compare report --corpus spark=spark.json --corpus claude=claude.json \\
        --corpus aurora=aurora.json --cost spark=0 --cost claude=runs/spark-claude/run.log --cost aurora=12.5 \\
        --out runs/compare
    # 3. after a person fills `correct` (y/n) in runs/compare/handcheck_blind.csv:
    uv run python -m napkin.seed.compare score --out runs/compare

The hand-check sheet shuffles facts from every corpus together and does not name the corpus, so marking it does
not depend on who wrote the fact; handcheck_key.csv maps each row back, and `score` reads both.
"""

from __future__ import annotations

import argparse
import csv
import json
import random
import re
import statistics
import sys
from collections import Counter, defaultdict
from pathlib import Path
from urllib.parse import urlsplit

FACTS_SQL = """
SELECT f.id, f.entity, f.key, f.qualifier, coalesce(f.value_num::text, f.value_text, f.value_bool::text) AS value,
       f.unit, f.market, f.period_start::text, f.period_end::text, f.period_basis, f.status,
       (SELECT coalesce(json_agg(json_build_object('quote', e.quote, 'uri', s.uri, 'publisher', s.publisher,
                'tier', s.tier, 'published_at', c.published_at::text)), '[]'::json)
          FROM layers.evidence e JOIN layers.excerpts x ON x.id = e.excerpt_id
          JOIN layers.captures c ON c.id = x.capture_id JOIN layers.sources s ON s.id = c.source_id
         WHERE e.fact_id = f.id) AS evidence
  FROM layers.facts f WHERE f.entity = ANY(%s)
"""
CELLS_SQL = """
SELECT cs.leaf, cs.lens, cs.market, cs.version, cs.confidence, cs.sources, v.summary
  FROM layers.cell_status cs LEFT JOIN layers.cell_versions v ON v.cell_id = cs.cell AND v.version = cs.version
 WHERE cs.leaf = ANY(%s) AND cs.version IS NOT NULL
"""


def export(dsn: str, leaves: list[str], name: str = "") -> dict:
    import psycopg
    from psycopg.rows import dict_row
    with psycopg.connect(dsn, row_factory=dict_row) as conn:
        conn.execute("SELECT set_config('napkin.org', 'org/napkin', true)")
        facts = conn.execute(FACTS_SQL, (["category/" + lf for lf in leaves],)).fetchall()
        cells = conn.execute(CELLS_SQL, (leaves,)).fetchall()
    return {"name": name, "leaves": leaves, "facts": facts, "cells": cells}


def load(spec: str) -> tuple[str, dict]:
    name, _, where = spec.partition("=")
    if where.endswith(".json"):
        return name, json.loads(Path(where).read_text())
    raise SystemExit(f"--corpus {name}=<file.json>: export a database first (compare export)")


def leaf_of(f: dict) -> str:
    return str(f["entity"]).split("/", 1)[-1]


def norm(t) -> str:
    return re.sub(r"\s+", " ", str(t or "").strip().lower())


def fact_key(f: dict) -> tuple:
    return (leaf_of(f), f["key"], norm(f.get("qualifier")), f["market"], (f.get("period_end") or "")[:4])


def domain(uri: str) -> str:
    return (urlsplit(uri).hostname or "").removeprefix("www.")


def usable(f: dict) -> bool:
    return f.get("status") in ("active", "contested", "history", "undated")


def profile(c: dict) -> dict:
    facts = [f for f in c["facts"] if usable(f)]
    ev = [e for f in facts for e in (f.get("evidence") or [])]
    cells = c["cells"]
    lens = Counter(f["key"].split(".")[0] for f in facts)
    return {"facts": len(facts), "measures": len({f["key"] for f in facts}), "by_lens": dict(lens),
            "sources": len({e["uri"] for e in ev}), "publishers": len({e.get("publisher") for e in ev if e.get("publisher")}),
            "primary_share": round(sum(e.get("tier") == "primary" for e in ev) / len(ev), 3) if ev else None,
            "multi_source_facts": sum(len({e["uri"] for e in (f.get("evidence") or [])}) > 1 for f in facts),
            "cells": len(cells), "cells_by_confidence": dict(Counter(x.get("confidence") for x in cells)),
            "cell_sources_median": statistics.median([x.get("sources") or 0 for x in cells]) if cells else None}


def agreement(a: dict, b: dict) -> dict:
    """Facts both corpora hold for the same leaf, measure, qualifier, market and year: same value or not."""
    def index(c):
        d = defaultdict(set)
        for f in c["facts"]:
            if usable(f):
                d[fact_key(f)].add(norm(f["value"]))
        return d
    ia, ib = index(a), index(b)
    both = ia.keys() & ib.keys()
    same = sum(bool(ia[k] & ib[k]) for k in both)
    da = {domain(e["uri"]) for f in a["facts"] for e in (f.get("evidence") or [])}
    db = {domain(e["uri"]) for f in b["facts"] for e in (f.get("evidence") or [])}
    return {"in_both": len(both), "same_value": same, "different_value": len(both) - same,
            "only_in_first": len(ia.keys() - ib.keys()), "only_in_second": len(ib.keys() - ia.keys()),
            "source_domains_shared": len(da & db), "source_domains_first": len(da), "source_domains_second": len(db)}


def cost_of(spec: str) -> float | None:
    """A number of dollars, or a run.log whose last 'run ended' line carries the Claude cost (0 for a local run)."""
    if re.fullmatch(r"[0-9.]+", spec):
        return float(spec)
    p = Path(spec)
    if not p.exists():
        return None
    total = 0.0
    for line in p.read_text(errors="replace").splitlines():
        if "=== run ended:" in line:
            try:
                s = json.loads(line.split("=== run ended:", 1)[1])
                total += (s.get("claude") or {}).get("cost_usd", 0) + (s.get("claude_fallback") or {}).get("cost_usd", 0)
            except ValueError:
                pass
    return round(total, 4)


def blind_sheet(corpora: dict[str, dict], per_corpus: int, out: Path, seed: int = 11) -> int:
    rng = random.Random(seed)
    rows = []
    for name, c in corpora.items():
        facts = [f for f in c["facts"] if usable(f) and f.get("evidence")]
        for f in rng.sample(facts, min(per_corpus, len(facts))):
            e = f["evidence"][0]
            rows.append({"corpus": name, "leaf": leaf_of(f), "key": f["key"], "qualifier": f.get("qualifier") or "",
                         "value": f["value"], "unit": f.get("unit") or "", "period": f.get("period_end") or "",
                         "market": f["market"], "quote": e["quote"], "url": e["uri"]})
    rng.shuffle(rows)
    with (out / "handcheck_blind.csv").open("w", newline="") as fh, (out / "handcheck_key.csv").open("w", newline="") as kh:
        w, k = csv.writer(fh), csv.writer(kh)
        w.writerow(["row", "leaf", "key", "qualifier", "value", "unit", "period", "market", "quote", "url", "correct"])
        k.writerow(["row", "corpus"])
        for i, r in enumerate(rows, 1):
            w.writerow([i, r["leaf"], r["key"], r["qualifier"], r["value"], r["unit"], r["period"], r["market"],
                        r["quote"], r["url"], ""])
            k.writerow([i, r["corpus"]])
    return len(rows)


def score(out: Path) -> dict:
    key = {r["row"]: r["corpus"] for r in csv.DictReader((out / "handcheck_key.csv").open())}
    got: dict[str, Counter] = defaultdict(Counter)
    for r in csv.DictReader((out / "handcheck_blind.csv").open()):
        mark = r["correct"].strip().lower()[:1]
        if mark in ("y", "n"):
            got[key[r["row"]]][mark] += 1
    return {n: {"marked": c["y"] + c["n"], "correct": c["y"],
                "precision": round(c["y"] / (c["y"] + c["n"]), 3) if c["y"] + c["n"] else None} for n, c in got.items()}


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description="Compare category corpora built different ways.")
    sub = ap.add_subparsers(dest="cmd", required=True)
    e = sub.add_parser("export", help="write a corpus (facts, evidence, cells) for some leaves to JSON")
    e.add_argument("--dsn", required=True)
    e.add_argument("--leaves", nargs="+", required=True)
    e.add_argument("--name", default="")
    e.add_argument("--out", type=Path, required=True)
    r = sub.add_parser("report", help="profile each corpus, their agreement, their cost, and a blind hand-check sheet")
    r.add_argument("--corpus", action="append", required=True, metavar="NAME=FILE.json")
    r.add_argument("--cost", action="append", default=[], metavar="NAME=DOLLARS|RUN.LOG")
    r.add_argument("--sample", type=int, default=25, help="facts per corpus in the blind sheet")
    r.add_argument("--out", type=Path, required=True)
    s = sub.add_parser("score", help="precision per corpus from the marked blind sheet")
    s.add_argument("--out", type=Path, required=True)
    a = ap.parse_args(argv)
    if a.cmd == "export":
        data = export(a.dsn, a.leaves, a.name)
        a.out.write_text(json.dumps(data, default=str))
        print(f"{len(data['facts'])} facts, {len(data['cells'])} cells -> {a.out}")
        return 0
    if a.cmd == "score":
        print(json.dumps(score(a.out), indent=1))
        return 0
    corpora = dict(load(c) for c in a.corpus)
    costs = {n: cost_of(v) for n, _, v in (c.partition("=") for c in a.cost)}
    a.out.mkdir(parents=True, exist_ok=True)
    names = list(corpora)
    rep = {"profile": {n: profile(c) | {"cost_usd": costs.get(n)} for n, c in corpora.items()}, "agreement": {}}
    for i, x in enumerate(names):
        for y in names[i + 1:]:
            rep["agreement"][f"{x} vs {y}"] = agreement(corpora[x], corpora[y])
    for n in names:
        p = rep["profile"][n]
        p["cost_per_fact_usd"] = round(costs[n] / p["facts"], 4) if costs.get(n) is not None and p["facts"] else None
    (a.out / "comparison.json").write_text(json.dumps(rep, indent=1, default=str))
    print(json.dumps(rep, indent=1, default=str))
    print(f"{blind_sheet(corpora, a.sample, a.out)} facts in {a.out / 'handcheck_blind.csv'} to mark y/n in `correct`; "
          f"then: compare score --out {a.out}", file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main())
