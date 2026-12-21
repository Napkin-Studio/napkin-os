"""A start_campaign question can be skipped (answer_question `skip: true`, middleware-api §8.3;
features/research-skip-question.clan). The field stays empty, the job goes on as it does for a question
nobody answers, and the skip is recorded: a decision, a chat message, a gap and a run-log event."""

import json

import pytest

from napkin import runlog
from napkin.util import TaskError

from fakes import FakeModel, FakeResearch
from test_no_halt import BMW, LABELLED, TONIC, TWO_BRANDS, MiniHost, drive, reasoned, start

NO_BRAND = "Launch it in Ireland this spring."
NO_MARKET = "Brand: Harbour Tonic\nLaunch the tonic this spring."


def skip_write(h, q, who="human:u"):
    """The view: the person's message (answer.skipped) as their own write, then nothing on the field."""
    mid = f"msg_SKIP{len(h.chain):04d}"
    h.data.setdefault("intake", {}).setdefault("messages", {})[mid] = {
        "role": "user", "by": who, "at": "2026-11-12T10:00:00Z", "text": "Skipped", "job_id": "job_test0001",
        "answer": {"question_id": q["id"], "skipped": True}}
    did = f"d_TESTSKIP{len(h.chain):04d}"
    h.chain.insert(0, {"id": did, "kind": "edit", "agent": "human", "action": "answer_question",
                       "targets": [f"{h.doc}#intake.messages[{mid}]"], "rationale": f"{q['id']} skipped by {who}"})


def skipper(fields, asked):
    """Skip every question about one of `fields`; anything else fails the test."""
    def answer(job, h, q):
        fld = q["address"].partition("#campaign.")[2]
        asked.append(fld)
        assert fld in fields, f"asked about {fld}: {q['text']}"
        skip_write(h, q)
        job.answer(h.clan(), {"job_id": job.id, "question_id": q["id"], "skip": True})
    return answer


def skip_recorded(host, job, fld):
    label = fld.replace("_", " ")
    assert fld in job.skipped_fields
    assert {"stage": "identify", "reason": "skipped"} in job.gaps
    d = next(d for d in host.chain if d.get("agent") != "human"
             and d["reasoning"]["decided"] == f"Went on without the {label}: you skipped the question.")
    assert d["action"] == "identify" and "human:u skipped" in d["rationale"]
    assert d["reasoning"]["attention"].startswith(f"You skipped the question, so the job went on without the {label}")
    assert any(m.startswith(f"You skipped it, so I went on without the {label}") for m in host.messages())
    reasoned(host)


@pytest.mark.parametrize("prompt,fld", [(NO_BRAND, "brand"), (TWO_BRANDS, "brand")])
def test_a_skipped_brand_stays_empty_and_the_run_goes_on(store, prompt, fld):
    host, asked = MiniHost(prompt), []
    job = start(store, host)
    v = drive(job, host, skipper({"brand", "categories"}, asked))
    assert asked[0] == "brand" and asked.count("brand") == 1, "a skipped question is not asked again"
    assert v["state"] == "done"
    assert "brand" not in host.data["campaign"]
    skip_recorded(host, job, "brand")
    assert not job.unattended, "a skip is not nobody answering: later questions are still asked"


class QueryLog(FakeResearch):
    """The fake research port, keeping what each search asked and the category it named."""

    def __init__(self):
        super().__init__()
        self.queries, self.categories = [], []

    def search(self, query, lens, market, entity=None, category=None, **kw):
        self.queries.append(query)
        self.categories.append(category)
        return super().search(query, lens, market, entity=entity, category=category, **kw)


def test_a_skipped_category_still_runs_research_without_the_category_benchmarks(store):
    # UAT 2026-12-21 (a B2B brief): the person skipped the category question and research did not run at all
    # ("research needs a category, so it does not run"), so there was no report. Now the lenses still run,
    # about the brand in each market, and nothing is filed about a category.
    host, asked, research = MiniHost(BMW), [], QueryLog()
    job = start(store, host, research=research)
    v = drive(job, host, skipper({"categories"}, asked))
    assert asked == ["categories"]
    assert v["state"] == "done"
    assert "categories" not in host.data["campaign"], "a skip never takes the material's reading"
    skip_recorded(host, job, "categories")
    assert any(m.startswith("You skipped it, so I went on without the categories: research still runs")
               for m in host.messages())
    assert not [g for g in job.gaps if g["stage"] == "research"], job.gaps
    assert research.queries and set(research.categories) == {None}
    assert not any("Category:" in q for q in research.queries)
    assert "research_merge" in host.actions()
    assert host.facts and not any(f["entity"].startswith("category/") for f in host.facts)
    said = next(m for m in host.messages() if m.startswith("Ran without a category"))
    assert "the category benchmarks were skipped" in said
    merge = next(d for d in host.chain if d["action"] == "research_merge")
    assert "Ran without a category" in merge["reasoning"]["attention"]
    assert "report" in host.data, "with facts pinned there is a report"


def test_a_sentence_naming_a_vertical_is_not_offered_the_whole_vertical(store):
    # UAT 2026-12-21: "B2B: Mastercard Services and Commerce Media sold to marketers..." matched the Media
    # vertical's alias and offered all six of its leaves, none of which fits. A sentence that matches only a
    # vertical goes to the closest-leaves call, which may find nothing; the person can then skip, and the
    # research searches with their words.
    words = "Our media business, sold to marketers at an industry festival"
    host, research, model, seen = MiniHost(BMW), QueryLog(), FakeModel(), []

    def answer(job, h, q):
        assert q["address"].endswith("#campaign.categories")
        seen.append(q)
        if len(seen) == 1:
            job.answer(h.clan(), {"job_id": job.id, "question_id": q["id"], "text": words})
        else:
            skip_write(h, q)
            job.answer(h.clan(), {"job_id": job.id, "question_id": q["id"], "skip": True})
    job = start(store, host, model=model, research=research)
    v = drive(job, host, answer)
    assert v["state"] == "done" and len(seen) == 2
    again = seen[1]
    assert [o for o in again["options"] if "value" in o] == [], again["options"]
    assert "or skip this question" in again["text"]
    assert any(m.startswith(f"\"{words}\" does not match a category leaf I know. If you skip it, research still "
                            f"runs") for m in host.messages())
    assert "classify_category" in [c[0] for c in model.calls], "the closest leaves were asked for"
    assert any(f"Category: {words}." in q for q in research.queries), research.queries[:2]
    said = next(m for m in host.messages() if m.startswith("Ran without a category"))
    assert words[:40] in said


def test_a_full_stop_or_a_comma_is_not_part_of_the_word_it_ends(layers):
    # UAT 2026-12-21: "...at an industry festival. Not consumer payments." matched neither word: the matcher kept
    # the full stop. A "." inside a word still counts ("0.0", a leaf code).
    assert layers.find("Not consumer payments.") == ["finance.cards_payments"]
    assert layers.find("Cider, mostly.") == ["alcohol.cider"]
    assert layers.find("(cider)") == ["alcohol.cider"]
    assert "alcohol.low_no" in layers.find("A 0.0 stout.")
    assert layers.find("It is finance.cards_payments.") == ["finance.cards_payments"]
    assert layers.find("...") == []


def test_the_matcher_is_the_same_in_the_middleware_and_the_test_backing():
    from napkin.layers import pg
    import layers_backing
    for text in ("Not consumer payments.", "A 0.0 stout.", "finance.cards_payments.", ".net, c++!", "..."):
        assert pg._match_words(text) == layers_backing._match_words(text), text
    assert pg._match_words("payments.").split() == ["payments"]
    assert pg._match_words("0.0 finance.cards_payments.").split() == ["0.0", "finance.cards", "payments"]


def test_the_tree_has_leaves_for_b2b_payments_marketing_services_and_commerce_media(layers):
    assert layers.find("merchant services") == ["finance.merchant_b2b_payments"]
    assert layers.find("adtech") == ["media.marketing_adtech"]
    assert "retail.retail_media" in layers.find("commerce media")
    names = {l["code"]: l for l in layers.leaves()}
    assert names["media.marketing_adtech"]["provisional"] and names["finance.merchant_b2b_payments"]["regulated"]


def test_a_skipped_market_goes_on_without_one_and_ends_saying_why(store):
    host, asked = MiniHost(NO_MARKET, categories=TONIC), []
    job = start(store, host)
    v = drive(job, host, skipper({"markets"}, asked))
    assert asked == ["markets"]
    assert v["state"] == "done"
    assert "markets" not in host.data["campaign"]
    skip_recorded(host, job, "markets")
    assert {"stage": "research", "reason": "no_market"} in job.gaps
    assert any(m.startswith("Nothing to research: no market is settled") for m in host.messages())


def test_a_skip_is_an_answer_event_in_the_run_log(store, tmp_path):
    runlog.configure(str(tmp_path), bodies=True)
    try:
        host, asked = MiniHost(NO_BRAND), []
        job = start(store, host)
        job.caps.runlog = runlog.open_log(job.id, "start_campaign@1.0", "org/test-agency")
        drive(job, host, skipper({"brand", "categories"}, asked))
    finally:
        runlog.configure(None)
    events = [json.loads(line) for p in tmp_path.rglob("*.jsonl") for line in p.read_text().splitlines()]
    answers = [e for e in events if e.get("ev") == "answer"]
    assert answers and all(e.get("skipped") is True for e in answers)


@pytest.mark.parametrize("extra,why", [
    ({}, "exactly one of option_id, text and skip"),
    ({"skip": True, "text": "x"}, "exactly one of option_id, text and skip"),
    ({"skip": True, "option_id": "o"}, "exactly one of option_id, text and skip"),
    ({"option_id": "o", "text": "x"}, "exactly one of option_id, text and skip"),
    ({"skip": True, "option_id": "o", "text": "x"}, "exactly one of option_id, text and skip"),
    ({"skip": False}, "skip, when given, must be true"),
    ({"skip": "yes"}, "skip, when given, must be true"),
])
def test_answer_question_takes_exactly_one_of_option_text_and_skip(store, extra, why):
    host = MiniHost(NO_BRAND)
    job = start(store, host)
    seen = []

    def answer(job, h, q):
        if not seen:
            seen.append(q)
            with pytest.raises(TaskError) as e:
                job.answer(h.clan(), {"job_id": job.id, "question_id": q["id"], **extra})
            assert e.value.status == 400 and why in e.value.message
            assert job.view()["state"] == "needs_input", "a refused answer leaves the question open"
        skip_write(h, q)
        job.answer(h.clan(), {"job_id": job.id, "question_id": q["id"], "skip": True})
    assert drive(job, host, answer)["state"] == "done" and seen
