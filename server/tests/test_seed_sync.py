"""napkin.seed.sync: replaying one category database into another through layers.append_fact, against a real
PostgreSQL (NAPKIN_TEST_PG_ADMIN, else pgserver; skipped with neither).

The pages are stubbed: the sync reads each cited URL, and here a URL answers from a dict, so no network is used.
"""

from __future__ import annotations

import datetime
import hashlib
import os
import secrets
import sys
from pathlib import Path

import psycopg
import pytest
from psycopg import sql
from psycopg.conninfo import conninfo_to_dict, make_conninfo

from napkin.seed import pagecheck, sync
from napkin.seed.store import Store

LAYERS_SERVICE = Path(__file__).resolve().parents[2] / "layers-service"
ORG = "org/napkin"
NOW = datetime.datetime.now(datetime.UTC).isoformat(timespec="seconds")

PAGES = {
    "https://example.test/a": "Alpha Research says the share of cider is 10 percent across Ireland this year.",
    "https://example.test/b": "Beta Insight reports that the pub channel sells 44 million litres each year.",
    "https://example.test/c": "Gamma Media lists a 3 percent rise in grocery volume.",
}


def _admin():
    admin = os.environ.get("NAPKIN_TEST_PG_ADMIN")
    if admin:
        return admin
    try:
        import tempfile

        import pgserver
        return pgserver.get_server(tempfile.mkdtemp(prefix="napkin-sync-"), cleanup_mode="stop").get_uri("postgres")
    except ImportError:
        pytest.skip("no PostgreSQL for the sync tests: set NAPKIN_TEST_PG_ADMIN or install pgserver")


def _make_db(base: str, name: str) -> str:
    """A migrated category database with its owner and app roles, as provision-databases.sh makes Aurora's."""
    sys.path.insert(0, str(LAYERS_SERVICE))
    try:
        from napkin_layers.migrate import migrate
    finally:
        sys.path.remove(str(LAYERS_SERVICE))
    owner, app = f"{name}_owner", f"{name}_app"
    with psycopg.connect(base, autocommit=True) as su:
        su.execute(sql.SQL("CREATE ROLE {} NOLOGIN").format(sql.Identifier(owner)))
        su.execute(sql.SQL("CREATE ROLE {} LOGIN").format(sql.Identifier(app)))
        su.execute(sql.SQL("CREATE DATABASE {} OWNER {}").format(sql.Identifier(name), sql.Identifier(owner)))
        su.execute(sql.SQL("REVOKE ALL ON DATABASE {} FROM PUBLIC").format(sql.Identifier(name)))
        su.execute(sql.SQL("GRANT CONNECT, TEMPORARY ON DATABASE {} TO {}").format(sql.Identifier(name),
                                                                                  sql.Identifier(app)))
    kw = conninfo_to_dict(base)
    kw.pop("password", None)
    with psycopg.connect(make_conninfo(**{**kw, "dbname": name}), autocommit=True) as c:
        migrate(c, "category", owner, app, None)
    return make_conninfo(**{**kw, "dbname": name, "user": app})


@pytest.fixture(scope="module")
def base():
    return _admin()


@pytest.fixture(scope="module")
def run_id():
    return "s" + secrets.token_hex(3)


def _cap(url: str, text: str) -> pagecheck.Capture:
    return pagecheck.Capture(url=url, title=url, retrieved_at=NOW, published_at="2026-09-01",
                             published_basis="page_metadata", content_sha256=hashlib.sha256(text.encode()).hexdigest(), excerpts=[text])


def _put(store: Store, conn, leaf: str, key: str, unit: str, value, url: str, quote: str, qualifier=None):
    """One fact written the way the seed writes it, with its page captured."""
    ids = store.write_capture(conn, url, url.split("/")[-1], "secondary", "example.test", _cap(url, PAGES[url]))
    start = PAGES[url].index(quote)
    fact = {"id": "f_" + secrets.token_hex(8), "layer": "category", "entity": "category/" + leaf, "key": key,
            "market": "IE", "market_basis": "stated", "value": value, "unit": unit, "licence": "open", "method": "report"}
    if qualifier:
        fact["qualifier"] = qualifier
    store.append(conn, fact, [{"excerpt_id": ids[0], "quote": quote, "quote_start": start}],
                 {"id": "d_" + secrets.token_hex(8), "kind": "pin", "handler": "test", "action": "seed",
                  "rationale": "test", "cites": ids})
    return fact["id"], ids[0]


def _measures(dsn: str) -> list[dict]:
    with psycopg.connect(dsn) as c:
        rows = c.execute("""SELECT key, lens, units[1] FROM layers.measures
                             WHERE cardinality = 'one' AND qualifier = 'none' AND status <> 'retired' ORDER BY key""")
        return [{"key": r[0], "lens": r[1], "unit": r[2]} for r in rows]


def _leaves(dsn: str) -> list[str]:
    with psycopg.connect(dsn) as c:
        return [r[0] for r in c.execute("SELECT code FROM layers.categories ORDER BY ordinal LIMIT 3")]


@pytest.fixture(scope="module")
def source(base, run_id):
    """A finished corpus: three facts on two leaves, and one cell citing a fact and an excerpt."""
    dsn = _make_db(base, f"{run_id}_src")
    m, (la, lb) = _measures(dsn), _leaves(dsn)[:2]
    store = Store(dsn, ORG)
    with psycopg.connect(dsn, autocommit=True) as conn:
        with conn.transaction():
            store.scope(conn)
            f1, x1 = _put(store, conn, la, m[0]["key"], m[0]["unit"], 10, "https://example.test/a", "share of cider is 10 percent")
            f2, _ = _put(store, conn, la, m[1]["key"], m[1]["unit"], 44, "https://example.test/b", "sells 44 million litres")
            f3, _ = _put(store, conn, lb, m[0]["key"], m[0]["unit"], 3, "https://example.test/c", "3 percent rise")
            store.open_cells(conn, la, "IE")
            store.confirm(conn, {"leaf": la, "lens": m[0]["lens"], "market": "IE", "summary": "Cider is a tenth.",
                                 "change_note": "First version.", "author": "agent:test",
                                 "citations": [{"fact_id": f1}, {"excerpt_id": x1}],
                                 "decision": {"id": "d_" + secrets.token_hex(8), "kind": "synthesis",
                                              "handler": "test", "action": "confirm_cell", "rationale": "test",
                                              "cites": [f1, x1]}})
    return {"dsn": dsn, "leaves": (la, lb), "measures": m, "facts": (f1, f2, f3), "lens": m[0]["lens"]}


@pytest.fixture
def target(base, run_id):
    return _make_db(base, f"{run_id}_t{secrets.token_hex(3)}")


@pytest.fixture(autouse=True)
def pages(monkeypatch):
    """Each URL answers from PAGES; a URL in `gone` is unreachable; `changed` serves other text."""
    state = {"gone": set(), "changed": {}}

    def read_pages(wanted, workers=8):
        out = {}
        for url in wanted:
            if url in state["gone"]:
                out[url] = sync.Page(None, "fetch_failed")
            else:
                out[url] = sync.Page(_cap(url, state["changed"].get(url, PAGES[url])))
        return out
    monkeypatch.setattr(sync, "read_pages", read_pages)
    return state


def counts(dsn: str) -> dict:
    with psycopg.connect(dsn) as c:
        c.execute("SELECT set_config('napkin.org', %s, true)", (ORG,))
        return {t: c.execute(f"SELECT count(*) FROM layers.{t}").fetchone()[0]
                for t in ("facts", "evidence", "sources", "captures", "excerpts", "decisions", "cell_versions")}


def run(source, target, **kw):
    return sync.run(source["dsn"], target, ORG, **kw)


def test_empty_target_gets_the_facts_and_the_cell(source, target):
    r = run(source, target)
    assert r["outcomes"] == {"created": 3}
    assert r["cells"] == {"confirmed": 1}
    assert counts(target)["facts"] == 3 and counts(target)["cell_versions"] == 1
    assert r["verified_share"] == 1.0 and not r.get("held")


def test_a_second_run_changes_nothing(source, target):
    run(source, target)
    before = counts(target)
    r = run(source, target)
    assert r["already_synced"] == 3 and not r.get("outcomes")
    assert counts(target) == before
    assert r["cells"] == {"skipped (target has one)": 1}


def test_a_fact_the_target_already_holds_is_corroborated_not_duplicated(source, target, base, run_id):
    store, (la, _) = Store(target, ORG), source["leaves"]
    m = source["measures"][0]
    with psycopg.connect(target, autocommit=True) as conn, conn.transaction():
        store.scope(conn)
        _put(store, conn, la, m["key"], m["unit"], 10, "https://example.test/a", "share of cider is 10 percent")
    r = run(source, target)
    assert r["outcomes"] == {"corroborated": 1, "created": 2}
    assert counts(target)["facts"] == 3


def test_another_value_for_the_same_thing_is_kept_beside_it(source, target):
    store, (la, _) = Store(target, ORG), source["leaves"]
    m = source["measures"][0]
    with psycopg.connect(target, autocommit=True) as conn, conn.transaction():
        store.scope(conn)
        _put(store, conn, la, m["key"], m["unit"], 12, "https://example.test/a", "share of cider is 10 percent")
    r = run(source, target)
    assert r["outcomes"] == {"contested": 1, "created": 2}
    assert counts(target)["facts"] == 4         # both values stay


def test_an_unreachable_page_holds_its_fact_and_writes_nothing_for_it(source, target, pages):
    pages["gone"].add("https://example.test/c")
    r = run(source, target, min_verified=0.5)
    assert r["outcomes"] == {"created": 2, "held:fetch_failed": 1}
    assert [h["outcome"] for h in r["held"]] == ["held:fetch_failed"]
    assert counts(target)["facts"] == 2 and counts(target)["sources"] == 2


def test_a_quote_the_page_no_longer_holds_is_not_sent(source, target, pages):
    pages["changed"]["https://example.test/b"] = "Beta Insight has rewritten this page entirely."
    r = run(source, target, min_verified=0.5)
    assert r["outcomes"]["held:not_in_page"] == 1 and counts(target)["facts"] == 2


def test_too_few_verified_stops_before_any_write(source, target, pages):
    pages["gone"].update(["https://example.test/b", "https://example.test/c"])
    r = run(source, target, min_verified=0.9)
    assert "stopped" in r and "outcomes" not in r
    assert counts(target) == {t: 0 for t in counts(target)} | {"decisions": 0}


def test_a_dry_run_reports_what_would_happen_and_writes_nothing(source, target):
    r = run(source, target, dry=True)
    assert r["outcomes"] == {"created": 3} and r["cells"] == {"would confirm": 1}
    assert all(v == 0 for v in counts(target).values())


def test_only_the_asked_leaves_are_replayed(source, target):
    r = run(source, target, leaves=[source["leaves"][1]])
    assert r["outcomes"] == {"created": 1} and counts(target)["facts"] == 1


def test_a_retracted_fact_is_not_replayed(source, base, run_id, target):
    dsn = _make_db(base, f"{run_id}_r{secrets.token_hex(3)}")
    store, la, m = Store(dsn, ORG), source["leaves"][0], source["measures"][0]
    with psycopg.connect(dsn, autocommit=True) as conn, conn.transaction():
        store.scope(conn)
        fid, _ = _put(store, conn, la, m["key"], m["unit"], 10, "https://example.test/a", "share of cider is 10 percent")
        store.apply_corrections(conn, {"retract": [{"fact": fid, "reason": "wrong"}]})
    r = sync.run(dsn, target, ORG, cells=False)
    assert r["source_facts"] == 0


def test_a_database_refusal_rolls_the_whole_fact_back(source, target):
    with psycopg.connect(target, autocommit=True) as conn:
        rep = sync.Replay(Store(target, ORG), conn, {}, dry=False)

        def refused():
            conn.execute("INSERT INTO layers.sources (id, uri, domain, tier, licence, added_by_org) "
                         "VALUES ('src_a', 'u', 'd', 'secondary', 'open', %s)", (ORG,))
            conn.execute("INSERT INTO layers.sources (id, uri, domain, tier, licence, added_by_org) "
                         "VALUES ('not-an-id', 'u2', 'd', 'secondary', 'open', %s)", (ORG,))
        out, detail = rep.tx(refused)
        assert out == "refused" and detail["why"]
    assert counts(target)["sources"] == 0            # the first insert went with it
