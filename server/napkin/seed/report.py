"""What a seeding run produced, from its units.jsonl: the pilot report.

    uv run python -m napkin.seed.report --run-dir runs/spark-pilot [--sample 50]

Prints one JSON object: units done, failed and left; facts proposed, written and
rejected (by reason); research gaps (by cause, so a throttling engine shows);
time per unit; and, for a --shadow run, how the System 1 checker's scores line
up with what the pipeline did: pages it scored against the ones the main model
chose (AUC, and agreement at p 0.5), and the spread of its scores on written
facts. Writes <run-dir>/handcheck.csv: a random sample of written facts with
their quotes and the checker's p, and an empty `correct` column for a person.
"""

from __future__ import annotations

import argparse
import csv
import json
import random
import re
import statistics
import sys
from collections import Counter
from pathlib import Path


def rows_of(path: Path) -> list[dict]:
    """The last row per (leaf, lens, phase): a resumed run logs a unit again."""
    last = {}
    for line in path.read_text().splitlines():
        try:
            r = json.loads(line)
        except ValueError:
            continue
        if isinstance(r, dict) and "phase" in r:
            last[(r.get("leaf"), r.get("lens"), r["phase"])] = r
    return list(last.values())


def auc(pos: list[float], neg: list[float]) -> float | None:
    """P(a chosen page scores above one not chosen); ties count half."""
    if not pos or not neg:
        return None
    wins = sum((p > n) + 0.5 * (p == n) for p in pos for n in neg)
    return round(wins / (len(pos) * len(neg)), 4)


def gap_cause(error: str) -> str:
    # "...: SearXNG found nothing (unresponsive: google)" -> "SearXNG found nothing"
    m = re.search(r"(SearXNG [^(:]+|Tavily [^(:]+|Nova [^(:]+|[a-z_]+: the model [^(:]+)", error or "")
    return m.group(1).strip() if m else (error or "")[:60]


def report(rows: list[dict]) -> dict:
    facts = [r for r in rows if r["phase"] == "facts"]
    cells = [r for r in rows if r["phase"] == "cell"]
    secs = [r["seconds"] for r in facts if isinstance(r.get("seconds"), (int, float)) and not r.get("left_for_next_run")]
    rejected, outcomes = Counter(), Counter()
    for r in facts:
        rejected.update(r.get("facts_rejected") or {})
        outcomes.update(r.get("outcomes") or {})
    written = sum(outcomes.values())
    out = {
        "units": {"facts_done": sum(1 for r in facts if r.get("cell") == "facts written"),
                  "cells_written": sum(1 for r in cells if str(r.get("cell")).startswith("v")),
                  "failed": sum(1 for r in rows if r.get("error") and not r.get("left_for_next_run")),
                  "left_for_next_run": sum(1 for r in rows if r.get("left_for_next_run"))},
        "facts": {"proposed": sum(r.get("facts_proposed", 0) for r in facts), "written": written,
                  "per_unit": round(written / len(facts), 2) if facts else 0, "outcomes": dict(outcomes),
                  "rejected": dict(rejected.most_common())},
        "research": {"searches": sum(r.get("searches", 0) for r in rows),
                     "passages_kept": sum(r.get("passages_kept", 0) for r in rows),
                     "passages_dropped": sum(r.get("passages_dropped", 0) for r in rows),
                     "gaps": dict(Counter(gap_cause(r["error"]) for r in rows if r.get("error")).most_common())},
        "seconds_per_unit": {"median": statistics.median(secs), "max": max(secs)} if secs else None,
    }
    filed = Counter()
    for r in facts:
        filed.update(r.get("filed") or {})
    if filed:
        out["filing"] = {"same_leaf": filed["same"], "other_leaf": filed["other"], "none_dropped": filed["none"],
                         "other_share": round(filed["other"] / max(filed["same"] + filed["other"], 1), 3)}
    pages = [p for r in facts for p in ((r.get("laya") or {}).get("pages") or []) if p.get("p") is not None]
    scored = [f for r in facts for f in ((r.get("laya") or {}).get("facts") or [])]
    if pages or scored:
        chosen = [p["p"] for p in pages if p.get("chosen")]
        passed = [p["p"] for p in pages if not p.get("chosen")]
        fp = [f["p"] for f in scored if f.get("p") is not None]
        out["shadow"] = {
            "pages": {"scored": len(pages), "chosen": len(chosen), "auc_chosen_vs_not": auc(chosen, passed),
                      "agree_at_0_5": round(sum((p["p"] >= 0.5) == bool(p.get("chosen")) for p in pages)
                                            / len(pages), 4) if pages else None},
            "facts": {"scored": len(fp), "unchecked": len(scored) - len(fp),
                      "below_0_5": sum(1 for p in fp if p < 0.5),
                      "quartiles": [round(q, 4) for q in statistics.quantiles(fp, n=4)] if len(fp) >= 2 else fp},
        }
        cp = [f["p_category"] for f in scored if f.get("p_category") is not None]
        if cp:
            out["shadow"]["filing"] = {"scored": len(cp), "below_0_5": sum(1 for p in cp if p < 0.5),
                                       "quartiles": [round(q, 4) for q in statistics.quantiles(cp, n=4)] if len(cp) >= 2 else cp}
    return out


def sample(rows: list[dict], n: int, seed: int = 7) -> list[dict]:
    scored = [{"leaf": r["leaf"], "lens": r["lens"], **f} for r in rows if r["phase"] == "facts"
              for f in ((r.get("laya") or {}).get("facts") or [])]
    return random.Random(seed).sample(scored, min(n, len(scored)))


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description="Report on a seeding run from its units.jsonl.")
    ap.add_argument("--run-dir", type=Path, required=True)
    ap.add_argument("--sample", type=int, default=50, help="facts in handcheck.csv (needs a --shadow run)")
    a = ap.parse_args(argv)
    log = a.run_dir / "units.jsonl"
    if not log.exists():
        ap.error(f"no {log}")
    rows = rows_of(log)
    print(json.dumps(report(rows), indent=1))
    picked = sample(rows, a.sample)
    if picked:
        path = a.run_dir / "handcheck.csv"
        with path.open("w", newline="") as fh:
            w = csv.writer(fh)
            w.writerow(["searched_leaf", "filed_leaf", "lens", "fact", "key", "value", "unit", "quotes", "laya_p",
                        "laya_filing_p", "correct", "filed_correctly"])
            for f in picked:
                w.writerow([f["leaf"], f.get("filed_leaf") or f["leaf"], f["lens"], f["fact"], f["key"], f["value"],
                            f["unit"], " | ".join(f["quotes"]), f["p"], f.get("p_category"), "", ""])
        print(f"{len(picked)} facts to check by hand: {path}", file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main())
