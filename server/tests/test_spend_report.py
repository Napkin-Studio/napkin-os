"""Spend reporting (napkin/spend_report.py): the scope header napkin-web signs is kept with each job that spends, and the
job's running cost goes back to napkin-web, once per tick and at the job's end. No network: the usage service is a stand-in."""

import json
import threading
import time
from types import SimpleNamespace

import httpx
import pytest

from napkin import runlog
from napkin.capabilities import Capabilities
from napkin.deck import job as deck_job
from napkin.spend_report import SpendReporter, job_cost
from napkin.model import ModelPort

from conftest import Server
from fakes import FakeModel, FakeResearch
from test_brand_tasks import CLIENT, b64, model as brand_model, post as plain_post
from brand_fixtures import BIBLE_PAGES, make_pdf

TOKEN = "tok.ABC-opaque_123"
IDENTIFY = {"file": {"name": "Tidewell-brand-book-2026.pdf", "pages": 48, "text": "\n".join(BIBLE_PAGES)}, "client": CLIENT,
            "brand_clans": [{"document_id": "bc-1", "path": "agency/tidewell/original.clan", "name": "Original", "default": True}]}


class FakeUsage:
    """napkin-web's /api/internal/usage: records every post; `fail` makes the next n posts fail."""

    def __init__(self, fail=0):
        self.posts, self.fail, self.seen = [], fail, threading.Event()

    def post(self, url, json=None, headers=None, timeout=None):
        self.posts.append({"url": url, "json": json, "headers": headers, "timeout": timeout})
        self.seen.set()
        if self.fail > 0:
            self.fail -= 1
            raise httpx.ConnectError("down")
        return SimpleNamespace(status_code=200, json=lambda: {"ok": True, "counted": len(json["jobs"]), "refused": 0})

    def jobs(self):
        return [j for p in self.posts for j in p["json"]["jobs"]]


def wait_for(cond, secs=5):
    t0 = time.monotonic()
    while not cond():
        assert time.monotonic() - t0 < secs, "timed out"
        time.sleep(0.01)


@pytest.fixture
def usage():
    return FakeUsage()


@pytest.fixture
def srv(tmp_path, usage):
    s = Server(tmp_path, model=brand_model(), settings_kw={"usage_url": "http://web.test/", "usage_key": "KEY"})
    s.app.state.mw.spend._client = usage
    yield s
    s.stop()


def submit(s, task, inp, scope=TOKEN, doc="brief-1"):
    return httpx.post(s.url + "/v1/tasks", headers={"X-Napkin-Scope": scope} if scope else {}, timeout=30,
                      json={"request_kind": "middleware", "payload": {"task": task, "input": inp}, "clan": {"id": doc, "version": 1}})


def test_the_scope_header_reaches_the_job_and_the_final_report_follows_its_end(srv, usage):
    r = submit(srv, "brand_identify", IDENTIFY)
    assert r.status_code == 200
    wait_for(lambda: usage.posts)
    (j,) = usage.jobs()
    assert j["scope"] == TOKEN and j["task"] == "brand_identify" and j["job"] == r.json()["job"]["id"] and j["usd"] > 0
    assert isinstance(j["started"], int) and abs(j["started"] - time.time()) < 60
    assert usage.posts[0]["url"] == "http://web.test/api/internal/usage"
    assert usage.posts[0]["headers"] == {"Authorization": "Bearer KEY"}
    assert set(usage.posts[0]["json"]) == {"jobs"} and set(j) == {"scope", "job", "task", "usd", "started"}
    # confirmed: dropped, so a later flush posts nothing more
    wait_for(lambda: not srv.app.state.mw.spend._jobs)
    n = len(usage.posts)
    srv.app.state.mw.spend.flush()
    assert len(usage.posts) == n


def test_the_scope_is_not_in_the_reply_or_the_document(srv, usage):
    r = submit(srv, "brand_identify", IDENTIFY)
    wait_for(lambda: usage.posts)
    assert TOKEN not in r.text
    # a long job's poll and its change carry none either
    p = submit(srv, "brand_build", {"file": {"name": "Tidewell-brand-book-2026.pdf", "data_b64": b64(make_pdf(BIBLE_PAGES))},
                                    "client": CLIENT, "workspace": "ws1", "mode": "new"})
    assert TOKEN not in p.text


def test_a_job_without_a_scope_is_never_reported(srv, usage):
    r = submit(srv, "brand_identify", IDENTIFY, scope=None)
    assert r.status_code == 200 and r.json()["trace"]["usage"]["input_tokens"] > 0
    time.sleep(0.2)
    srv.app.state.mw.spend.flush()
    assert usage.posts == [] and srv.app.state.mw.spend._jobs == {}


def test_a_scope_in_the_body_is_still_refused(srv):
    r = httpx.post(srv.url + "/v1/tasks", headers={"X-Napkin-Scope": TOKEN}, timeout=10,
                   json={"request_kind": "middleware", "scope": {"org": "x"}, "payload": {"task": "brand_identify", "input": {}},
                         "clan": {"id": "d", "version": 1}})
    assert r.status_code == 400


def test_reporting_is_off_without_both_settings(tmp_path):
    for kw in ({}, {"usage_url": "http://web.test"}, {"usage_key": "K"}):
        s = Server(tmp_path, model=brand_model(), settings_kw=kw)
        try:
            assert s.app.state.mw.spend is None
            assert submit(s, "brand_identify", IDENTIFY).status_code == 200
        finally:
            s.stop()


# -- the figure --------------------------------------------------------------------------------------------------

def caps_with(rl_totals=None, engine=0.0):
    caps = SimpleNamespace(runlog=runlog.RunLog(None, "j", "t@1.0", echo=False), engine_usd=engine)
    caps.runlog.stage_name = "s"
    return caps


def test_the_cost_adds_model_search_jev_pictures_and_the_deck_engine():
    caps = caps_with()
    rl = caps.runlog
    rl.model(purpose="p", model="claude-opus-5-5", secs=1, tin=1_000_000, tout=0, attempts=1, ok=True)
    model_cost = runlog.price("claude-opus-5-5", 1_000_000, 0)
    assert model_cost > 0
    rl.research(lens="l", market="IE", query="q", secs=1, cost=0.25)
    rl.jev(check="c", questions=1, secs=1, state_chars=4_000_000, cost=0.04)
    rl.picture(usd=0.5)
    caps.engine_usd = 1.5
    assert job_cost(caps) == pytest.approx(model_cost + 0.25 + 0.04 + 0.5 + 1.5)
    assert job_cost(caps_with()) == 0


def test_the_deck_engine_figure_is_captured_before_it_is_stripped_and_never_reaches_the_document():
    view = {"run": {"cost_usd": 2.0}, "payload": {"report": {"cost_usd": 2.0, "engine_usd_total": 2.0, "tokens": 5}}}
    assert deck_job.engine_cost(view) == (2.0, 2.0)
    assert deck_job.no_costs(view["payload"])["report"] == {"tokens": 5}
    job = deck_job.DeckJob.__new__(deck_job.DeckJob)
    job.caps, job._ledger0 = SimpleNamespace(engine_usd=0.0), None
    job._take_cost({"run": {"cost_usd": 3.0}})        # the document's ledger already held $3 from earlier segments
    assert job.caps.engine_usd == 0
    job._take_cost({"run": {"cost_usd": 4.25}})
    assert job.caps.engine_usd == 1.25
    job._take_cost({"run": {"cost_usd": 4.0}})        # only ever raised
    assert job.caps.engine_usd == 1.25


# -- the reporter ------------------------------------------------------------------------------------------------

def make_caps(usd):
    caps = caps_with()
    caps.engine_usd = usd
    return caps


def test_a_running_job_is_reported_as_it_grows_and_a_failing_post_is_retried_without_raising():
    web = FakeUsage(fail=2)
    rep = SpendReporter("http://web.test", "K", client=web)
    caps = make_caps(1.0)
    job = SimpleNamespace(state="running")
    rep.track(TOKEN, "job_1", "build_deck", caps, job)
    rep.flush()                    # fails: a warning, nothing raised
    rep.flush()                    # fails again
    assert len(web.posts) == 2 and "job_1" in rep._jobs
    rep.flush()                    # gets through
    assert web.jobs()[-1]["usd"] == 1.0 and rep._jobs["job_1"].sent == 1.0
    n = len(web.posts)
    rep.flush()                    # nothing new: nothing posted
    assert len(web.posts) == n
    caps.engine_usd = 2.5
    rep.flush()
    assert web.jobs()[-1]["usd"] == 2.5 and "job_1" in rep._jobs      # still running: kept
    job.state = "failed"                                              # it ends, spending a little more
    caps.engine_usd = 3.0
    rep.flush()
    assert web.jobs()[-1]["usd"] == 3.0 and rep._jobs == {}           # the final figure, then dropped


def test_a_failed_final_post_keeps_the_job_for_the_next_tick():
    web = FakeUsage(fail=1)
    rep = SpendReporter("http://web.test", "K", client=web)
    rep.track(TOKEN, "job_1", "t", make_caps(1.0))
    rep.finish("job_1")
    rep.flush()
    assert "job_1" in rep._jobs and rep._jobs["job_1"].over()
    rep.flush()
    assert rep._jobs == {} and web.jobs()[-1]["usd"] == 1.0


def test_an_error_status_is_a_warning_and_a_retry(caplog):
    web = FakeUsage()
    web.post = lambda *a, **kw: SimpleNamespace(status_code=401, json=lambda: {})
    rep = SpendReporter("http://web.test", "K", client=web)
    rep.track(TOKEN, "job_1", "t", make_caps(1.0))
    with caplog.at_level("WARNING", logger="napkin.spend"):
        rep.flush()
    assert "401" in caplog.text and "job_1" in rep._jobs


def test_a_job_that_spent_nothing_is_not_reported():
    web = FakeUsage()
    rep = SpendReporter("http://web.test", "K", client=web)
    rep.track(TOKEN, "job_1", "t", make_caps(0.0), SimpleNamespace(state="done"))
    rep.flush()
    assert web.posts == [] and rep._jobs == {}


def test_a_post_holds_at_most_a_thousand_jobs():
    web = FakeUsage()
    rep = SpendReporter("http://web.test", "K", client=web)
    for i in range(1500):
        rep.track(TOKEN, f"job_{i}", "t", make_caps(0.1))
    rep.flush()
    assert [len(p["json"]["jobs"]) for p in web.posts] == [1000, 500]


def test_the_queue_is_bounded_and_drops_the_oldest_finished_with_an_error(monkeypatch, caplog):
    from napkin import spend_report
    monkeypatch.setattr(spend_report, "MAX_TRACKED", 3)
    rep = SpendReporter("http://web.test", "K", client=FakeUsage())
    for i in range(3):
        rep.track(TOKEN, f"job_{i}", "t", make_caps(1.0))
    rep.finish("job_1")
    with caplog.at_level("ERROR", logger="napkin.spend"):
        rep.track(TOKEN, "job_3", "t", make_caps(1.0))
    assert set(rep._jobs) == {"job_0", "job_2", "job_3"} and "dropped" in caplog.text and "job_1" in caplog.text


def test_the_thread_posts_at_once_when_a_job_ends_and_stop_makes_one_last_post():
    web = FakeUsage()
    rep = SpendReporter("http://web.test", "K", every=3600, client=web)
    rep.start()
    rep.track(TOKEN, "job_1", "t", make_caps(1.0))
    rep.track(TOKEN, "job_2", "t", make_caps(2.0))
    rep.finish("job_1")
    wait_for(lambda: web.posts)
    assert [j["job"] for j in web.jobs()] == ["job_1", "job_2"] and "job_1" not in rep._jobs
    rep._jobs["job_2"].caps.engine_usd = 5.0
    rep.stop()                     # the middleware stops: the running job goes as it stands
    assert web.jobs()[-1] == {**web.jobs()[-1], "job": "job_2", "usd": 5.0}
    assert not rep._thread.is_alive()
    assert web.posts[-1]["timeout"] == 3.0


def test_an_unreachable_service_never_slows_a_job(tmp_path):
    class Slow(FakeUsage):
        def post(self, *a, **kw):
            super().post(*a, **kw)
            raise httpx.ConnectTimeout("slow")
    web = Slow()
    s = Server(tmp_path, model=brand_model(), settings_kw={"usage_url": "http://web.test", "usage_key": "K"})
    s.app.state.mw.spend._client = web
    try:
        r = submit(s, "brand_identify", IDENTIFY)
        assert r.status_code == 200
        wait_for(lambda: web.posts)
        assert submit(s, "brand_identify", IDENTIFY).status_code == 200
    finally:
        s.stop()
