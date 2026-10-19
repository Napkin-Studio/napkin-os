"""Replay a finished category corpus into another napkin_category database, through its own rules.

    python -m napkin.seed.sync --from <local app DSN> --to <target app DSN> [--leaves a.b c.d] [--dry-run]

A DSN may be `@path`: the file's first line is the DSN, so a password never sits on a command line.

For each fact in the source it re-reads the cited page, keeps only the quotes the page really holds
(pagecheck, as the seed does), writes source, capture and excerpts, and calls `layers.append_fact`. The
target's own rules decide what that means (created, corroborated, added, contested, superseded, history,
undated, or a refusal), so a target that already holds facts is merged into, never overwritten, and nothing
is edited or deleted. Cells follow: the source's latest version of each cell the target has none of, citing
the target's own fact and excerpt ids.

Repeating a run changes nothing: every replayed fact leaves a decision with a fixed id, and a fact whose
decision is already in the target is skipped without a fetch. `--dry-run` runs the same writes, each in its
own transaction, and rolls every one back; its outcomes are against the target as it is now.

Scope is category layer, `category/*` entities, one org; connects as the app role, so row-level security
applies. A run that verifies fewer than `--min-verified` of its facts stops before it writes anything.
"""

from __future__ import annotations

import argparse
import collections
import datetime
import decimal
import json
import logging
import sys
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from pathlib import Path

import httpx
import psycopg
from psycopg.rows import dict_row

from ..rules.quotes import find_quote
from . import pagecheck
from .store import Store, _h

HANDLER = "seed_sync@1"
log = logging.getLogger("napkin.seed.sync")

FACTS = """
SELECT id, entity, key, qualifier, market, market_basis, value_type, value_num, value_text, value_bool, unit,
       period_start::text AS period_start, period_end::text AS period_end, period_basis, licence, method
  FROM layers.facts
 WHERE layer = 'category' AND entity LIKE 'category/%%' AND status <> 'retracted'
   AND (%(e)s::text[] IS NULL OR entity = ANY(%(e)s))
 ORDER BY created_at, id"""
EVIDENCE = """
SELECT e.fact_id, e.quote, c.published_at::text AS published, s.uri, s.publisher, s.tier, s.domain
  FROM layers.evidence e JOIN layers.excerpts x ON x.id = e.excerpt_id JOIN layers.captures c ON c.id = x.capture_id
  JOIN layers.sources s ON s.id = c.source_id WHERE e.fact_id = ANY(%s)"""
CELLS = """
SELECT cs.leaf, cs.lens, cs.market, v.id AS version_id, v.summary, v.change_note, v.author
  FROM layers.cell_status cs JOIN layers.cell_versions v ON v.cell_id = cs.cell AND v.version = cs.version
 WHERE cs.version IS NOT NULL AND (%(l)s::text[] IS NULL OR cs.leaf = ANY(%(l)s))"""
CITES = """
SELECT cc.version_id, cc.fact_id, cc.excerpt_id, x.text AS excerpt, c.published_at::text AS published,
       s.uri, s.publisher, s.tier, s.domain
  FROM layers.cell_citations cc LEFT JOIN layers.excerpts x ON x.id = cc.excerpt_id
  LEFT JOIN layers.captures c ON c.id = x.capture_id LEFT JOIN layers.sources s ON s.id = c.source_id
 WHERE cc.version_id = ANY(%s)"""


def dsn_of(value: str) -> str:
    return Path(value[1:]).expanduser().read_text().splitlines()[0].strip() if value.startswith("@") else value


def _value(f: dict):
    v = {"number": f["value_num"], "text": f["value_text"], "boolean": f["value_bool"]}[f["value_type"]]
    if isinstance(v, decimal.Decimal):
        v = int(v) if v == v.to_integral_value() else float(v)
    return v


def fact_dict(f: dict) -> dict:
    d = {"id": f["id"], "layer": "category", "entity": f["entity"], "key": f["key"], "market": f["market"],
         "market_basis": f["market_basis"], "value": _value(f), "unit": f["unit"], "licence": f["licence"],
         "method": f["method"]}
    if f["qualifier"]:
        d["qualifier"] = f["qualifier"]
    if f["period_start"]:
        d.update(period_start=f["period_start"], period_end=f["period_end"], period_basis=f["period_basis"])
    return d


def fact_decision_id(fact_id: str) -> str:
    return "d_" + _h(HANDLER, fact_id)[:24]


@dataclass
class Source:
    facts: list[dict]
    evidence: dict[str, list[dict]]          # fact id -> evidence rows
    cells: list[dict]
    cites: dict[str, list[dict]]             # cell version id -> citation rows


def read_source(dsn: str, org: str, leaves: list[str], with_cells: bool = True) -> Source:
    with psycopg.connect(dsn, row_factory=dict_row) as c:
        c.read_only = True
        c.execute("SELECT set_config('napkin.org', %s, true)", (org,))
        facts = c.execute(FACTS, {"e": ["category/" + lf for lf in leaves] or None}).fetchall()
        evidence: dict[str, list[dict]] = collections.defaultdict(list)
        for r in c.execute(EVIDENCE, ([f["id"] for f in facts],)).fetchall():
            evidence[r["fact_id"]].append(r)
        cells, cites = [], {}
        if with_cells:
            cells = c.execute(CELLS, {"l": leaves or None}).fetchall()
            for r in c.execute(CITES, ([x["version_id"] for x in cells],)).fetchall():
                cites.setdefault(r["version_id"], []).append(r)
    return Source(facts, evidence, cells, cites)


# -- the pages ---------------------------------------------------------------------------------------------------
@dataclass
class Page:
    cap: pagecheck.Capture | None
    reason: str | None = None


def read_pages(wanted: dict[str, dict], workers: int = 8) -> dict[str, Page]:
    """url -> what the page holds now, each URL fetched once for every quote asked of it."""
    def one(item):
        url, w = item
        with httpx.Client(timeout=25) as client:
            cap, dropped = pagecheck.check(url, sorted(w["quotes"]), w["published"], client)
        return url, Page(cap, None if cap else (next(iter(dropped), "not_in_page")))
    with ThreadPoolExecutor(workers) as ex:
        return dict(ex.map(one, wanted.items()))


def locate(page: Page, quote: str) -> tuple[int, int, int] | None:
    """(excerpt index, start, end) of the quote in the excerpts the page check kept."""
    if page.cap:
        for i, text in enumerate(page.cap.excerpts):
            span = find_quote(text, quote)
            if span:
                return i, span[0], span[1]
    return None


class Dry(Exception):
    """Leave a transaction rolled back, with the result it would have had."""

    def __init__(self, result):
        self.result = result


class Replay:
    def __init__(self, store: Store, conn: psycopg.Connection, pages: dict[str, Page], dry: bool):
        self.store, self.conn, self.pages, self.dry = store, conn, pages, dry
        self.written: dict[str, list[str]] = {}          # url -> target excerpt ids, per capture written this run

    def tx(self, work):
        """One transaction, scoped; rolled back when dry. Returns work's result."""
        try:
            with self.conn.transaction():
                self.store.scope(self.conn)
                self.written.clear()
                result = work()
                if self.dry:
                    raise Dry(result)
                return result
        except Dry as d:
            return d.result
        except psycopg.Error as e:
            if e.sqlstate is None:      # a lost connection is not the database refusing a fact
                raise
            return "refused", {"why": str(e).strip().splitlines()[0][:300]}

    def place(self, uri: str, meta: dict, quote: str):
        """(target excerpt id, quote, start) for a quote on a page, or the reason it cannot be placed."""
        page = self.pages[uri]
        if not page.cap:
            return page.reason
        hit = locate(page, quote)
        if not hit:
            return "not_in_page"
        if uri not in self.written:
            self.written[uri] = self.store.write_capture(self.conn, uri, meta["publisher"], meta["tier"],
                                                         meta["domain"], page.cap)
        i, a, b = hit
        text = page.cap.excerpts[i]
        return self.written[uri][i], text[a:b], a

    def fact(self, f: dict, evs: list[dict]) -> tuple[str, dict]:
        """(outcome, detail). Outcomes: the database's own, 'held:<reason>', 'refused'."""
        def work():
            evidence, reasons = [], collections.Counter()
            for e in evs:
                got = self.place(e["uri"], e, e["quote"])
                if isinstance(got, str):
                    reasons[got] += 1
                else:
                    evidence.append({"excerpt_id": got[0], "quote": got[1], "quote_start": got[2]})
            if not evidence:
                return "held:" + (next(iter(reasons), "no_evidence")), {}
            decision = {"id": fact_decision_id(f["id"]), "kind": "pin", "handler": HANDLER, "action": "sync_fact",
                        "rationale": f"{f['key']} for {f['entity']} ({f['market']}), replayed with "
                                     f"{len(evidence)} re-checked passage(s).",
                        "cites": [e["excerpt_id"] for e in evidence]}
            out = self.store.append(self.conn, fact_dict(f), evidence, decision)
            return out["outcome"], {"fact": out["fact"], "kept": len(evidence), "of": len(evs)}
        return self.tx(work)

    def cell(self, c: dict, cites: list[dict], ids: dict[str, str]) -> tuple[str, dict]:
        def work():
            citations, dropped = [], 0
            for r in cites:
                if r["fact_id"]:
                    if r["fact_id"] in ids:
                        citations.append({"fact_id": ids[r["fact_id"]]})
                    else:
                        dropped += 1
                else:
                    got = self.place(r["uri"], r, r["excerpt"])
                    if isinstance(got, str):
                        dropped += 1
                    else:
                        citations.append({"excerpt_id": got[0]})
            if not citations:
                return "held:no_citation", {}
            if self.dry:       # its facts were rolled back, so a cell citing them cannot be tried; say what it would do
                return "would confirm", {"kept": len(citations), "dropped": dropped}
            self.store.open_cells(self.conn, c["leaf"], c["market"])
            cited = [x.get("fact_id") or x["excerpt_id"] for x in citations]
            out = self.store.confirm(self.conn, {
                "leaf": c["leaf"], "lens": c["lens"], "market": c["market"], "summary": c["summary"],
                "change_note": c["change_note"], "author": c["author"], "citations": citations,
                "decision": {"id": "d_" + _h(HANDLER, "cell", c["leaf"], c["lens"], c["market"], c["summary"])[:24],
                             "kind": "synthesis", "handler": HANDLER, "action": "sync_cell",
                             "rationale": f"{c['lens']} for {c['leaf']} ({c['market']}), replayed with "
                                          f"{len(citations)} citation(s).",
                             "cites": cited}})
            return "confirmed", {"version": out["version"], "kept": len(citations), "dropped": dropped}
        return self.tx(work)


# -- the run -----------------------------------------------------------------------------------------------------
def run(src_dsn: str, dst_dsn: str, org: str = "org/napkin", leaves: list[str] | None = None, dry: bool = False,
        min_verified: float = 0.9, cells: bool = True, workers: int = 8, run_dir: Path | None = None) -> dict:
    leaves = leaves or []
    src = read_source(src_dsn, org, leaves, cells)
    store = Store(dst_dsn, org)
    report: dict = {"at": datetime.datetime.now(datetime.UTC).isoformat(timespec="seconds"),
                    "dry_run": dry, "org": org, "leaves": leaves or "all", "source_facts": len(src.facts)}
    with psycopg.connect(dst_dsn, autocommit=True, connect_timeout=60) as conn:
        with conn.transaction():
            store.scope(conn)
            done = {r[0] for r in conn.execute("SELECT id FROM layers.decisions WHERE id = ANY(%s)",
                                               ([fact_decision_id(f["id"]) for f in src.facts],))}
        todo = [f for f in src.facts if fact_decision_id(f["id"]) not in done]
        report["already_synced"] = len(src.facts) - len(todo)
        log.info("%d facts in the source, %d already synced, %d to replay", len(src.facts), report["already_synced"],
                 len(todo))

        wanted: dict[str, dict] = {}

        def want(uri, published, quote):
            w = wanted.setdefault(uri, {"quotes": set(), "published": published})
            w["quotes"].add(quote)
        for f in todo:
            for e in src.evidence.get(f["id"], []):
                want(e["uri"], e["published"], e["quote"])
        for c in src.cells:
            for r in src.cites.get(c["version_id"], []):
                if r["excerpt_id"]:
                    want(r["uri"], r["published"], r["excerpt"])
        log.info("reading %d pages", len(wanted))
        pages = read_pages(wanted, workers)
        reasons = collections.Counter(p.reason for p in pages.values() if not p.cap)
        report["pages"] = {"read": len(pages), "unreadable": dict(reasons)}

        verified = sum(1 for f in todo if any(
            (p := pages.get(e["uri"])) and p.cap and locate(p, e["quote"]) for e in src.evidence.get(f["id"], [])))
        share = verified / len(todo) if todo else 1.0
        report["verified_share"] = round(share, 4)
        if share < min_verified:
            report["stopped"] = f"verified share {share:.1%} is under --min-verified {min_verified:.0%}; nothing written"
            return _finish(report, run_dir)

        rep = Replay(store, conn, pages, dry)
        outcomes, held, ids = collections.Counter(), [], {}
        by_leaf: dict[str, collections.Counter] = collections.defaultdict(collections.Counter)
        for n, f in enumerate(todo, 1):
            out, detail = rep.fact(f, src.evidence.get(f["id"], []))
            outcomes[out] += 1
            by_leaf[f["entity"].split("/", 1)[1]][out] += 1
            if "fact" in detail:
                ids[f["id"]] = detail["fact"]
            if out.startswith("held") or out == "refused":
                held.append({"fact": f["id"], "entity": f["entity"], "key": f["key"], "outcome": out, **detail})
            if n % 25 == 0 or n == len(todo):
                log.info("facts %d/%d  %s", n, len(todo), dict(outcomes))
        # a fact synced on an earlier run still has the id its decision recorded
        if done:
            with conn.transaction():
                store.scope(conn)
                said = dict(conn.execute("SELECT decision_id, min(fact_id) FROM layers.evidence "
                                         "WHERE decision_id = ANY(%s) GROUP BY 1", (list(done),)).fetchall())
            ids.update({f["id"]: said[fact_decision_id(f["id"])] for f in src.facts
                        if fact_decision_id(f["id"]) in said})
        report.update(outcomes=dict(outcomes), by_leaf={k: dict(v) for k, v in sorted(by_leaf.items())}, held=held)

        cell_out = collections.Counter()
        with conn.transaction():
            store.scope(conn)
            have = {tuple(r) for r in conn.execute(
                "SELECT leaf, lens, market FROM layers.cell_status WHERE version IS NOT NULL")}
        for c in src.cells:
            if (c["leaf"], c["lens"], c["market"]) in have:
                cell_out["skipped (target has one)"] += 1
                continue
            out, detail = rep.cell(c, src.cites.get(c["version_id"], []), ids)
            cell_out[out] += 1
            if out not in ("confirmed", "would confirm"):
                report.setdefault("cells_held", []).append({"leaf": c["leaf"], "lens": c["lens"], "outcome": out, **detail})
        report["cells"] = dict(cell_out)
    return _finish(report, run_dir)


def _finish(report: dict, run_dir: Path | None) -> dict:
    if run_dir:
        run_dir.mkdir(parents=True, exist_ok=True)
        stamp = report["at"].replace(":", "").replace("-", "")
        (run_dir / f"sync-{stamp}.json").write_text(json.dumps(report, indent=1, default=str))
    return report


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description="Replay a category corpus into another napkin_category database.")
    ap.add_argument("--from", dest="src", required=True, help="source app-role DSN, or @file")
    ap.add_argument("--to", dest="dst", required=True, help="target app-role DSN, or @file")
    ap.add_argument("--org", default="org/napkin")
    ap.add_argument("--leaves", nargs="*", default=[], help="<vertical>.<leaf> codes; default every category entity")
    ap.add_argument("--dry-run", action="store_true", help="do every write, then roll each back")
    ap.add_argument("--min-verified", type=float, default=0.9, help="stop before writing under this share verified")
    ap.add_argument("--no-cells", action="store_true")
    ap.add_argument("--workers", type=int, default=8, help="pages fetched at once")
    ap.add_argument("--run-dir", type=Path, default=Path("runs/sync"))
    a = ap.parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(message)s", stream=sys.stderr)
    logging.getLogger("httpx").setLevel(logging.WARNING)
    report = run(dsn_of(a.src), dsn_of(a.dst), a.org, a.leaves, a.dry_run, a.min_verified, not a.no_cells, a.workers,
                 a.run_dir)
    print(json.dumps({k: v for k, v in report.items() if k not in ("held", "by_leaf", "cells_held")}, indent=1))
    return 2 if "stopped" in report else 0


if __name__ == "__main__":
    sys.exit(main())
