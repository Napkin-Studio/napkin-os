"""ask: a person's question about the research, answered where they asked it.

The question is answered first from what the document already holds (its pins
and findings). jev then says whether that answer answers the question; when it
does not, or nothing could be said, the lens's researchers search with the
question as their focus, and the question is answered again over everything,
the new facts included. Without jev, the answer's own `missing` list decides.

The answer is written to `data.asks[<id>]`: under the section it was asked in
(its lens), or as a section of its own when the person asked about something
the research did not cover. Every sentence is checked in code like a report
claim (it cites pins or findings the document holds, and states no figure they
do not). jev's scores go in the decisions' reasoning, never on the page.
"""

from __future__ import annotations

import logging
import re
import time

from ..doc import LENS_TITLES, LENSES, build_materials, ctx_data, ctx_facts, ctx_findings, ctx_sources, decision, \
    field_value, lens_of_key, out_of_use, read_of
from ..jev import JevError, choice, noul
from ..rules.cite import clean_claim
from ..rules.figures import ID_IN_TEXT, numbers_in
from ..util import bad, iso, uid, ulid_like
from .. import reasoning as rsn
from .research import Researcher, validate_research

log = logging.getLogger("napkin.ask")

# jev's status choice (call 1) says whether to search: anything but answered searches.
# at most this many web searches for one question
SEARCHES = 2
# A person waits on the answer: it is written within ASK_BUDGET_S of the job starting (owner, 2026-11-12:
# no longer than a whole brief or research, about 3 minutes). A search starts only with SEARCH_NEEDS_S
# left; one still running at the deadline is cut, and the answer is written from what it found by then.
ASK_BUDGET_S = 150.0
SEARCH_NEEDS_S = 75.0
MAX_PINS = 160
# The search rule (UAT 2026-12-11: an answer that listed what it lacked, jev answered 0.96 but grounded 0.24,
# ran no search). Besides jev's "not answered", a question searches when its first answer lists something
# missing or jev's grounded score is under the grounded bar. Both are settings: ask_search_gaps (env
# NAPKIN_ASK_SEARCH_GAPS, on) and ask_grounded_min (env NAPKIN_ASK_GROUNDED_MIN, 0.5).
GROUNDED_MIN = 0.5
# a person's pointer for searching again ("Where else should it look?")
HINT_CHARS = 300
# Why something the answer still lacks is missing: only what the run itself shows (owner, 2026-12-03: no claim
# about where information is or is not available). not_searched comes from the search record; the other two
# from jev reading what the searches found.
GAP_CAUSES = ("no_source", "unconfirmed", "not_searched")
# jev's "the sources say something about it" at or above this: unconfirmed, else no_source
SPEAKS_TO = 0.5
EXCERPT_CHARS = 24_000

SYSTEM = """You answer an advertising planner's question about their campaign research, from the pinned
facts and findings you are given and nothing else. Write one to four plain sentences, each citing the ids
it rests on. State no number that is not the value of a pin you cite (or written in a finding you cite).
When the facts do not answer the question, say what they do show, if anything, and list in `missing` what
would be needed to answer it; never fill a gap from outside knowledge. `lens` is the research lens the
question belongs to (keep the one given, when one is given). `topic` is a short heading for the question,
two to five words. When `about` names a pin or finding, the person asked from that item: the question is
about it ("this", "it", "the figure" mean it), so answer about that item first, citing it.
When `about_fact` is given, it is that fact in full: each source's quote, publisher, title, url and its
published and retrieved dates, the fact's `as_of` date, its `confidence` and how many sources it rests on. A
question about the fact itself (when it is from, where it comes from, how sure we are of it) is answered
from these, citing the fact: the date its quote states ("in late 2023"), who says it (the publisher), and
how sure we are (its confidence, and that it rests on one source or several). You may state a number its
quotes or its dates hold. Write ids only in `cites`, never in a sentence's text."""


# ids a model wrote into a sentence, with the brackets around them: "… late 2023 (f_A55…, f_B12…)."
_ID_GROUP = re.compile(r"\s*[(\[]\s*(?:(?:see |cites? )?" + ID_IN_TEXT.pattern + r"[\s,;]*(?:and\s+)?)+[)\]]")


def no_ids(text):
    """The sentence as a person reads it: what it rests on is in its cites, not its text."""
    if not isinstance(text, str):
        return text
    t = ID_IN_TEXT.sub("", _ID_GROUP.sub("", text))
    return re.sub(r"\s+([.,;:])", r"\1", re.sub(r"[ \t]{2,}", " ", t)).strip()


def _obj(props: dict) -> dict:
    return {"type": "object", "additionalProperties": False, "required": list(props), "properties": props}


def schema(cite_ids: list[str]) -> dict:
    claim = _obj({"text": {"type": "string"},
                  "cites": {"type": "array", "items": {"type": "string", "enum": cite_ids or ["(none)"]}}})
    return _obj({"sentences": {"type": "array", "items": claim},
                 "missing": {"type": "array", "items": {"type": "string"}},
                 "lens": {"type": "string", "enum": LENSES},
                 "topic": {"type": "string"}})


def check_about(clan: dict, about) -> str | None:
    """`input.about`: the fact (`f_…`) or finding (`fi_…`) the question was asked from. It must be in the
    document and still in use: not superseded, excluded or rejected, and a finding none of whose cites is."""
    if about is None:
        return None
    if not isinstance(about, str) or not about.startswith(("f_", "fi_")):
        raise bad("input.about, when given, is a fact id (f_…) or a finding id (fi_…)")
    excluded = out_of_use(clan)
    if about.startswith("fi_"):
        f = next((x for x in ctx_findings(clan) if x.get("id") == about), None)
        if f is None:
            raise bad(f"input.about: no finding {about} in this document")
        if f.get("status") not in ("proposed", "verified") or set(f.get("cites") or []) & excluded:
            raise bad(f"input.about: finding {about} is out of use (rejected, or it cites an excluded fact)")
        return about
    p = next((x for x in ctx_facts(clan) if x.get("id") == about), None)
    if p is None:
        raise bad(f"input.about: no fact {about} in this document")
    if p.get("status") == "superseded" or about in excluded:
        raise bad(f"input.about: fact {about} is out of use (excluded, rejected or replaced)")
    return about


def same_words(question) -> str:
    """A question as matched against earlier ones: lower case, punctuation and whitespace collapsed."""
    return re.sub(r"[\W_]+", " ", str(question or "").lower()).strip()


def check_again(inp: dict) -> tuple[bool, str | None]:
    """`again`: search even though the same question searched before and found nothing; `hint`: where else to
    look, in the person's words (it joins the search's focus)."""
    again = inp.get("again", False)
    if not isinstance(again, bool):
        raise bad("input.again, when given, is true or false")
    hint = inp.get("hint")
    if hint is not None and not isinstance(hint, str):
        raise bad("input.hint, when given, is text: where else to look")
    hint = re.sub(r"\s+", " ", hint or "").strip()
    if len(hint) > HINT_CHARS:
        raise bad(f"input.hint is longer than {HINT_CHARS} characters")
    return again, hint or None


def check_ask_id(clan: dict, ask_id) -> str | None:
    """`ask_id`, when given, names a question already in the document: asking it again answers it in place."""
    if ask_id is None:
        return None
    asks = ctx_data(clan).get("asks")
    if not isinstance(ask_id, str) or not isinstance(asks, dict) or not isinstance(asks.get(ask_id), dict):
        raise bad("input.ask_id, when given, names a question in clan.data.asks")
    return ask_id


def validate(clan: dict, inp: dict) -> tuple[str, str | None, str | None]:
    q = inp.get("question")
    if not isinstance(q, str) or not q.strip():
        raise bad("input.question is required: what the person asked")
    if len(q) > 1000:
        raise bad("input.question is longer than 1000 characters")
    lens = inp.get("lens")
    if lens is not None and lens not in LENSES:
        raise bad(f"input.lens, when given, is one of {LENSES}")
    about = check_about(clan, inp.get("about"))
    validate_research(clan, {"lenses": [lens or LENSES[0]]})  # markets, as research needs (a category is optional)
    return q.strip(), lens, about


class Asker:
    def __init__(self, doc, base, clan, handler, caps, question, lens, settings, attachments=(), about=None,
                 aid=None, asked_in=None, again=False, hint=None):
        self.doc, self.base, self.clan, self.handler, self.caps = doc, base, clan, handler, caps
        self.question, self.lens, self.settings = question, lens, settings
        # the fact or finding the question was asked from (checked by validate): first in the evidence
        self.about = about
        self.data = ctx_data(clan)
        # a search reads the documents attached to the campaign too (the host adds their text)
        self.materials, _ = build_materials({"attachments": list(attachments or [])}, self.data)
        self.read = []  # what the searches read: [{title, publisher, url, excerpts}], for the gaps' check
        # asked again (ask_id), or a question the run found in the prompt: answered in its own record
        self.aid = aid or ulid_like("ask_", 1, doc, question)
        prev = (self.data.get("asks") or {}).get(self.aid) if isinstance(self.data.get("asks"), dict) else None
        # where the question was asked: prompt (the run found it in the person's ask), else a later question
        self.asked_in = asked_in or (prev.get("asked_in") if isinstance(prev, dict) else None)
        # searching again (the person asked to, with where else to look): the earlier empty search is no bar
        self.again, self.hint = bool(again), hint
        self.search_gaps = bool(getattr(settings, "ask_search_gaps", True))
        self.grounded_min = float(getattr(settings, "ask_grounded_min", GROUNDED_MIN))

    # -- earlier asks of the same question ---------------------------------------------
    def same_asks(self):
        """This document's earlier records of the same question (same words, same lens asked in), newest first."""
        asks = self.data.get("asks") if isinstance(self.data.get("asks"), dict) else {}
        words = same_words(self.question)
        out = []
        for a in asks.values():
            if not isinstance(a, dict) or same_words(a.get("question")) != words:
                continue
            lens = a["asked_lens"] if "asked_lens" in a else (a.get("lens") if a.get("in_section") else None)
            if lens == self.lens:
                out.append(a)
        return sorted(out, key=lambda a: str(a.get("answered_at") or a.get("asked_at") or ""), reverse=True)

    def empty_before(self):
        """The newest earlier ask of this question whose searches ran and added no facts:
        {at, sources, searches}, or None."""
        for a in self.same_asks():
            ran = [x for x in a.get("searches") or [] if isinstance(x, dict) and not x.get("skipped")]
            if ran and not a.get("new_facts"):
                return {"at": a.get("answered_at") or a.get("asked_at"), "sources": int(a.get("web_sources") or 0),
                        "searches": len(ran)}
            if ran:
                return None  # the newest search on it found something: nothing to hold back
        return None

    def read_before(self):
        """The pages earlier searches on this question read (asks[].searches[].urls)."""
        return list(dict.fromkeys(u for a in self.same_asks() for x in a.get("searches") or []
                                  if isinstance(x, dict) for u in x.get("urls") or [] if isinstance(u, str)))

    def why_search(self, sentences, missing, j):
        """The reasons the first answer calls for a search: a subset of not_answered, missing, grounded
        (with jev), or nothing_said / missing (without it)."""
        if j is None:
            return (["nothing_said"] if not sentences else []) + (["missing"] if missing else [])
        out = ["not_answered"] if j["status"] != "answered" else []
        if self.search_gaps:
            out += ["missing"] if missing else []
            out += ["grounded"] if j["grounded"] < self.grounded_min else []
        return out

    def focus_for(self, missing=None):
        base = self.question + (f" Specifically: {'; '.join(missing[:2])}" if missing else "")
        return base + (f" Look in: {self.hint}" if self.hint else "")

    # -- the evidence ------------------------------------------------------------
    def evidence(self, lens, extra=()):
        pins = [f for f in list(ctx_facts(self.clan)) + list(extra)
                if str(f.get("id", "")).startswith("f_") and f.get("status") != "superseded"]
        excluded = out_of_use(self.clan)
        pins = [p for p in pins if p["id"] not in excluded]
        if lens:
            mine = [p for p in pins if lens_of_key(p.get("key")) == lens]
            pins = mine + [p for p in pins if p not in mine]  # its own first; the rest may answer it too
        # the item asked about leads: a fact itself, or what a finding cites (never cut by MAX_PINS)
        about_fi = next((f for f in ctx_findings(self.clan) if f.get("id") == self.about), None) \
            if str(self.about or "").startswith("fi_") else None
        first = set(about_fi.get("cites") or []) if about_fi else {self.about}
        pins = [p for p in pins if p["id"] in first] + [p for p in pins if p["id"] not in first]
        pins = list({p["id"]: p for p in pins}.values())[:MAX_PINS]
        ids = {p["id"] for p in pins}
        fis = [f for f in ctx_findings(self.clan) if f.get("status") in ("proposed", "verified")
               and str(f.get("id", "")).startswith("fi_") and set(f.get("cites") or []) & ids
               and not set(f.get("cites") or []) & excluded]
        fis = [f for f in fis if f["id"] == self.about] + [f for f in fis if f["id"] != self.about]
        return {p["id"]: p for p in pins}, {f["id"]: f for f in fis}

    def about_in(self, pin_by, fi_by):
        """The item asked about, when it is still in the evidence (a review may have taken it out since)."""
        return self.about if self.about in pin_by or self.about in fi_by else None

    def about_fact(self, pin_by):
        """The fact asked about, in full, for the model: its quotes with their sources (publisher, title, url,
        published and retrieved dates), as_of, confidence. None when the question is not asked from a fact."""
        p = pin_by.get(self.about) if str(self.about or "").startswith("f_") else None
        if not p:
            return None
        srcs = ctx_sources(self.clan)
        quotes = p.get("quotes") or {}
        sources = []
        for sid in list(dict.fromkeys(list(p.get("sources") or []) + list(quotes))):
            s = srcs.get(sid) or {}
            sources.append({"id": sid, "quote": quotes.get(sid), "publisher": s.get("publisher"),
                            "title": s.get("title"), "url": s.get("url") or s.get("source"),
                            "published_at": s.get("published_at"), "retrieved_at": s.get("retrieved_at")})
        return {"id": p["id"], "value": p.get("value"), "unit": p.get("unit"), "market": p.get("market"),
                "as_of": p.get("as_of"), "retrieved_at": p.get("retrieved_at"), "confidence": p.get("confidence"),
                "source_count": len(sources), "sources": sources}

    def about_numbers(self, fact):
        """{fact id: the numbers a sentence citing the fact asked about may state}: those in its quotes, the
        parts of its dates (as_of, retrieved, each source's published and retrieved) and its source count."""
        if not fact:
            return None
        out = [float(fact["source_count"])]
        dates = [fact.get("as_of"), fact.get("retrieved_at")]
        for s in fact["sources"]:
            out += numbers_in(s.get("quote") or "")
            dates += [s.get("published_at"), s.get("retrieved_at")]
        for d in dates:
            out += [float(x) for x in re.findall(r"\d+", str(d or "")[:10])]
        return {fact["id"]: out}

    def names(self):
        brand = field_value(self.data, "brand") or {}
        return [brand.get("name", "")] + [c.get("name", "") for c in field_value(self.data, "competitor_set") or []
                                          if isinstance(c, dict)]

    # -- one answer ----------------------------------------------------------------
    def answer(self, lens, pin_by, fi_by):
        """-> (sentences, missing, lens, topic, dropped)."""
        payload = {"question": self.question, "about": self.about_in(pin_by, fi_by), "lens": lens,
                   "lens_title": LENS_TITLES.get(lens) if lens else None,
                   "brand": (field_value(self.data, "brand") or {}).get("name"),
                   "markets": field_value(self.data, "markets") or [],
                   "pins": [{"id": p["id"], "entity": p.get("entity"), "key": p.get("key"), "value": p.get("value"),
                             "unit": p.get("unit"), "market": p.get("market"), "as_of": p.get("as_of"),
                             "quote": next(iter((p.get("quotes") or {}).values()), None)} for p in pin_by.values()],
                   "findings": [{"id": f["id"], "statement": f.get("statement")} for f in fi_by.values()]}
        fact = self.about_fact(pin_by)
        if fact:
            payload["about_fact"] = fact
        more = self.about_numbers(fact)
        raw = self.caps.model.structured("ask_answer", SYSTEM, payload, schema(sorted(pin_by) + sorted(fi_by)),
                                         max_tokens=2000)
        out, dropped = [], []
        for s in raw.get("sentences") or []:
            c, why = clean_claim(no_ids(s.get("text")), s.get("cites"), pin_by, fi_by, self.names(), more)
            out.append(c) if c else dropped.append(why)
        missing = [str(m).strip() for m in raw.get("missing") or [] if str(m).strip()][:4]
        got = lens or (raw.get("lens") if raw.get("lens") in LENSES else None) or LENSES[0]
        topic = str(raw.get("topic") or "").strip()[:80] or self.question[:80]
        return out[:4], missing, got, topic, dropped

    def check(self, sentences, pin_by, fi_by):
        """jev on the answer -> ({answers, grounded} probabilities, None) or (None, why it was not checked)."""
        if not sentences:
            return None, "nothing could be said from the facts"
        if not self.caps.jev.configured:
            return None, "jev is not configured"
        used = {c for s in sentences for c in s["cites"]}
        facts = [f"{p.get('key')} = {p.get('value')}{' (' + p['market'] + ')' if p.get('market') else ''}"
                 for i, p in pin_by.items() if i in used] + [f["statement"] for i, f in fi_by.items() if i in used]
        fact = self.about_fact(pin_by)
        if fact and fact["id"] in used:  # the fact asked about: what its sources say, and when, and how sure
            facts += [f"as of {fact.get('as_of')}; confidence {fact.get('confidence')}; "
                      f"{fact['source_count']} source(s)"]
            facts += [f"{s.get('publisher') or s.get('url') or s['id']}"
                      f"{' (published ' + s['published_at'] + ')' if s.get('published_at') else ''}: “{s['quote']}”"
                      for s in fact["sources"] if s.get("quote")]
        state = {"question": self.question, "answer": " ".join(s["text"] for s in sentences), "facts": facts}
        # jev call 1 (owner, 2026-12-03): which of three the answer is, with a calibrated probability for each
        qs = {"status": choice("How much of the question does the answer answer?",
                               {"answered": "It answers the question asked, fully",
                                "partly": "It answers part of it: some of what was asked is not answered",
                                "not_answered": "It does not answer it, or answers a different question"}),
              "grounded": noul("Is every statement in the answer supported by the facts listed?",
                               "Every statement rests on the facts listed",
                               "Some statement goes beyond the facts listed")}
        try:
            out = self.caps.jev.ask(state, qs, "ask_research")
        except JevError as e:
            return None, str(e)
        picked, probs = out["status"]
        return {"status": picked if picked in ("answered", "partly", "not_answered") else "partly",
                "answers": float(probs.get("answered", 0.0)), "probs": probs, "grounded": out["grounded"]}, None

    def gap_causes(self, missing, searches):
        """jev call 2, on the final answer only, when it is not answered fully: for each thing still missing,
        whether the sources the searches read say anything about it. -> ([{text, cause}], why jev was not asked
        or None, jev's probabilities by item). Nothing about where information exists: only what we read."""
        ran = [x for x in searches if not x.get("skipped")]
        if not missing:
            return [], None, {}
        if not ran:
            return [{"text": m, "cause": "not_searched"} for m in missing], None, {}
        if not any(x.get("sources") for x in ran) or not self.read:
            return [{"text": m, "cause": "no_source"} for m in missing], None, {}
        if not self.caps.jev.configured:
            return [{"text": m, "cause": None} for m in missing], "jev is not configured", {}
        read, left = [], EXCERPT_CHARS
        for s in self.read:
            ex = []
            for e in s.get("excerpts") or []:
                if left <= 0:
                    break
                ex.append(e[:left])
                left -= len(ex[-1])
            read.append({"source": s.get("publisher") or s.get("title") or s.get("url"), "excerpts": ex})
        state = {"question": self.question, "sources_read": read}
        qs = {f"m{i}": noul(f"Do these sources say anything about this: {m}?",
                            "At least one source speaks to it, without stating it fully or clearly enough",
                            "None of the sources says anything about it") for i, m in enumerate(missing)}
        try:
            p = self.caps.jev.ask(state, qs, "ask_gaps")
        except JevError as e:
            return [{"text": m, "cause": None} for m in missing], str(e), {}
        return ([{"text": m, "cause": "unconfirmed" if p[f"m{i}"] >= SPEAKS_TO else "no_source"}
                 for i, m in enumerate(missing)], None, {m: p[f"m{i}"] for i, m in enumerate(missing)})

    # -- the job ---------------------------------------------------------------------
    # -- one web search ------------------------------------------------------------------
    def search_once(self, focus, n, lens, deadline, facts_append=(), skip_urls=()):
        """The researchers search once with `focus` first, for `lens` in every market. -> what it found:
        {facts, sources, search (the record's searches entry), decisions, contested, hits}. A search on one
        question is not the lens's run: its decisions target the ask, never the lens's runs, coverage or gaps."""
        markets = field_value(self.data, "markets") or []
        cats = (field_value(self.data, "categories") or [])[:2]
        here = f"{self.doc}#asks[{self.aid}]"
        clan_now = dict(self.clan, facts=list(ctx_facts(self.clan)) + list(facts_append))
        r = Researcher(self.doc, self.base, clan_now, self.handler, self.caps, [lens], markets, cats,
                       reuse_days=self.settings.reuse_days, concurrency=self.settings.research_concurrency,
                       seed=f"{self.aid}/{n}", question_first=True, skip_urls=skip_urls)
        res, rch, hits = r.run(focus=focus, deadline=deadline)
        read = [{"title": s.get("title"), "publisher": s.get("publisher"), "url": s.get("url"),
                 "excerpts": list(s.get("excerpts") or [])} for s in r.read_sources]
        found = rch["facts_append"]
        urls = [v.get("uri") for v in (res.get("sources") or {}).values() if v.get("uri")]
        for d in rch["decisions"]:
            if d.get("action") == "research_run":
                d["targets"], d["fields_changed"] = [here], ["asks"]
            elif d.get("action") == "research_merge":
                d["targets"] = [t for t in d["targets"] if "#selection." not in t] + [here]
                d["fields_changed"] = ["asks"]
        search = {"focus": focus[:300], "sources": len(urls), "urls": urls[:8], "facts": len(found)}
        if r.search_costs:
            search["cost"] = round(sum(r.search_costs), 4)
        if r.skipped_urls:  # the port cannot exclude pages: those read before were dropped before pinning
            search["left_out"] = len(set(r.skipped_urls))
        return {"facts": found, "sources": rch.get("sources_append") or [],
                "search": search,
                "decisions": rch["decisions"],
                "contested": (rch["data_patch"].get("selection") or {}).get("contested") or [], "hits": hits,
                "read": read}

    def run(self, progress=None, prefetch=None):
        """`prefetch`: a search_once that already ran for this question (start_campaign searches early for a
        question no lens covers); what it found is part of the evidence from the first answer."""
        deadline = time.monotonic() + ASK_BUDGET_S
        facts_append, sources_append, hits, searches, sel_contested, pre_decisions = [], [], [], [], [], []
        if prefetch:
            have = {f.get("id") for f in ctx_facts(self.clan)}
            facts_append = [f for f in prefetch["facts"] if f["id"] not in have]
            have_s = set(ctx_sources(self.clan))
            sources_append = [s for s in prefetch["sources"] if s["id"] not in have_s]
            searches, sel_contested = [prefetch["search"]], list(prefetch["contested"])
            pre_decisions, hits = list(prefetch["decisions"]), list(prefetch["hits"])
            self.read += prefetch.get("read") or []
        pin_by, fi_by = self.evidence(self.lens, facts_append)
        s1, missing1, lens, topic, dropped1 = self.answer(self.lens, pin_by, fi_by)
        j1, why1 = self.check(s1, pin_by, fi_by)
        reasons = self.why_search(s1, missing1, j1)
        search = bool(reasons)
        # the same question searched before and found nothing: not again on its own (the person may ask again,
        # with where else to look)
        already = self.empty_before() if search and not searches and not self.again else None
        if already:
            search = False
            self.caps.runlog.note("ask_search_held", detail="the same question searched before and found nothing",
                                  at=already["at"], sources=already["sources"], searches=already["searches"])
        if progress:
            progress(1)
        did_check = uid("d_", self.doc, self.base, "check_answer", self.aid)
        decisions = pre_decisions + [self.check_decision(did_check, s1, missing1, j1, why1, search, lens, dropped1,
                                                         reasons=reasons, already=already)]
        skip_urls = self.read_before() if search and self.again else []
        sel_patch, new_ids = None, []
        sentences, missing, j, why, dropped = s1, missing1, j1, why1, dropped1
        if search:
            # Up to SEARCHES web searches: the question first; then, when the
            # answer is still partial, what it said is missing. The client's
            # documents are not read again here: the research already read
            # them, and what they hold is in the facts the answer starts from.
            focus = self.focus_for(missing if searches else None)
            for n in range(len(searches), SEARCHES):
                left = deadline - time.monotonic()
                if left < SEARCH_NEEDS_S:
                    # Too little time for a search and an answer after it: answer from what is here.
                    self.caps.runlog.note("ask_search_skipped", search=n + 1, left_s=round(left, 1),
                                          detail="out of time: the question's time budget is nearly spent")
                    searches.append({"focus": focus[:300], "sources": 0, "urls": [], "facts": 0,
                                     "skipped": "out of time"})
                    break
                # leave time to answer over what it found
                got = self.search_once(focus, n, lens, deadline - 25.0, facts_append, skip_urls)
                self.read += got.get("read") or []
                hits += got["hits"]
                facts_append += [f for f in got["facts"] if f["id"] not in {x["id"] for x in facts_append}]
                sources_append += [s for s in got["sources"] if s["id"] not in {x["id"] for x in sources_append}]
                searches.append(got["search"])
                # A search on one question is not the lens's run: the lens's
                # runs, coverage and gaps stay as they were (what it did not
                # find is the answer's `missing`). What it found is pinned, and
                # a value it disagrees on is a contest, as any research's.
                sel_contested += got["contested"]
                decisions += got["decisions"]
                pin_by, fi_by = self.evidence(lens, facts_append)
                sentences, missing, _, _, dropped = self.answer(lens, pin_by, fi_by)
                j, why = self.check(sentences, pin_by, fi_by)
                answered = j["status"] == "answered" if j is not None else bool(sentences) and not missing
                if answered or not missing or n + 1 >= SEARCHES:
                    break
                focus = self.focus_for(missing)
        new_ids = [f["id"] for f in facts_append]
        search = any(not x.get("skipped") for x in searches)
        if sel_contested:
            old = [c for c in (self.data.get("selection") or {}).get("contested") or []
                   if c.get("id") not in {x["id"] for x in sel_contested}]
            sel_patch = {"contested": old + list({c["id"]: c for c in sel_contested}.values())}
        if progress:
            progress(2)
        if j is not None:
            status = {"answered": "answered", "partly": "partial" if sentences else "not_found",
                      "not_answered": "not_found"}[j["status"]]
        else:
            status = "answered" if sentences and not missing else ("partial" if sentences else "not_found")
        # asked from a fact or finding: shown under it, in the report only once a person adds it (their write)
        rec = {"id": self.aid, "question": self.question, "about": self.about, "in_report": self.about is None,
               "lens": lens, "in_section": self.lens is not None,
               "topic": topic, "answer": sentences, "missing": missing, "status": status, "searched": search,
               "new_facts": new_ids, "searches": searches,
               "web_sources": len({u for x in searches for u in x["urls"]}), "asked_at": iso(), "answered_at": iso(),
               "asked_lens": self.lens}
        if search:
            # searched and added nothing: a gap the page says so about (never written into the brief)
            rec["found_nothing"] = not new_ids
            costs = [x["cost"] for x in searches if isinstance(x.get("cost"), (int, float))]
            if costs:
                rec["searched_cost"] = round(sum(costs), 4)
        if already:
            rec["already_searched"] = already
        if self.again:
            rec["again"] = True
        if self.hint:
            rec["hint"] = self.hint
        left_out = sum(int(x.get("left_out") or 0) for x in searches)
        if left_out:
            rec["left_out"] = left_out  # pages earlier searches read, dropped from this one's before pinning
        # jev call 2: why each thing still missing is missing, in what the run itself shows
        gaps, gaps_why, gaps_p = (self.gap_causes(missing, searches) if status != "answered" else ([], None, {}))
        if gaps:
            rec["gaps"] = gaps
        self._gaps_note = (gaps, gaps_why, gaps_p)
        if self.asked_in:
            rec["asked_in"] = self.asked_in
            if self.asked_in == "prompt":  # the run's own: in the report's Your questions, never under one lens
                rec["in_report"], rec["in_section"] = True, False
        did = uid("d_", self.doc, self.base, "ask_research", self.aid)
        rec["decision"] = did
        decisions.append(self.answer_decision(did, rec, j, why, dropped, pin_by, fi_by))
        patch = {"asks": {self.aid: rec}}
        if sel_patch:
            patch["selection"] = sel_patch
        change = {"doc": self.doc, "base_version": self.base, "read": read_of(self.data, patch), "data_patch": patch,
                  "facts_append": facts_append, "findings_append": [], "sources_append": sources_append,
                  "decisions": decisions}
        said = {"answered": "Answered", "partial": "Partly answered", "not_found": "Not answered"}[status]
        result = {"summary": f"{said}: {self.question[:120]}"
                             + (f" (searched; {len(new_ids)} new fact(s))" if search else " (from the facts already here)"),
                  "ask": self.aid, "status": status, "searched": search}
        return result, change, hits

    # -- the record ------------------------------------------------------------------------
    def check_decision(self, did, sentences, missing, j, why, search, lens, dropped, reasons=(), already=None):
        cites = list(dict.fromkeys(c for s in sentences for c in s["cites"]))
        # With no answer yet there is nothing to cite, and a point naming a year or a figure must cite
        # something (UAT round 6: "states a figure and cites nothing" failed the whole ask): it rests on
        # the ask itself, where the answer and its missing list are written, as answer_decision does.
        ref = cites or [f"{self.doc}#asks[{self.aid}]"]
        where = LENS_TITLES.get(lens, lens)
        if j is not None:
            scored = (f"jev: {j['status'].replace('_', ' ')} (answers it fully {j['answers']:.2f}), rests on what it "
                      f"cites {j['grounded']:.2f}")
            because = [rsn.point(scored, ref)]
            basis = f"jev judged whether the answer from the facts already here answers the question ({scored})"
        else:
            because = [rsn.point(f"Not checked by jev: {why}", ref)]
            basis = "without jev, the answer's own list of what is missing decides"
        if missing:
            because.append(rsn.point(f"The answer lists what the facts here do not show: {'; '.join(missing)}", ref))
        if j is not None:
            g = j["grounded"]
            because.append(rsn.point(
                f"It rests on what it cites {g:.2f}, {'under' if g < self.grounded_min else 'at or above'} the "
                f"bar of {self.grounded_min:.2f}" + ("" if self.search_gaps else
                                                    " (the missing list and this bar are off: jev's status decides)"),
                ref))
        said = {"not_answered": "jev says it does not answer the question fully",
                "missing": "the answer lists something it lacks",
                "grounded": f"it rests on what it cites less than {self.grounded_min:.2f}",
                "nothing_said": "nothing could be said from the facts here"}
        if self.again:
            because.append(rsn.point("The person asked to search again" +
                                     (f", looking in: {self.hint}" if self.hint else ""), ref))
        if already:
            because.append(rsn.point(
                f"Asked before at {already['at']}: {already['searches']} search(es) read {already['sources']} "
                "source(s) and added no facts. It does not search the same question again on its own; the person "
                "can search again with where else to look", ref))
            rejected = [rsn.rej("search the web again", "the same search found nothing; it would spend for nothing "
                                                        "without a new pointer")]
        elif search:
            why_now = "; ".join(said[x] for x in reasons) or "the person asked to search again"
            because.append(rsn.point(f"It searches because {why_now}", ref))
            rejected = [rsn.rej("answer from the facts already here", why_now)]
        else:
            rejected = [rsn.rej("search the web", "the facts already here answer it, list nothing missing and rest on "
                                                  "what they cite; a search would spend for nothing")]
        head = "No search (already searched, nothing found)" if already else ("Search" if search else "No search")
        r = rsn.make(f"{head} for “{self.question[:100]}” ({where}).", because,
                     rsn.certainty("medium" if j is not None else "low", basis),
                     "the person asks for a search, or the question changes", rejected=rejected,
                     attention=f"The cite rule dropped {len(dropped)} sentence(s)." if dropped else None)
        return decision(self.doc, did, "edit", self.handler, "check_answer", "", [f"asks[{self.aid}]"], cites,
                        reasoning=r, fields_changed=["asks"])

    def answer_decision(self, did, rec, j, why, dropped, pin_by, fi_by):
        cites = list(dict.fromkeys([c for s in rec["answer"] for c in s["cites"]] + rec["new_facts"]))
        conf = [(pin_by.get(c) or fi_by.get(c) or {}).get("confidence") for c in cites]
        level = rsn.lowest(conf, default="low") if rec["answer"] else "low"
        because = [rsn.point(s["text"], s["cites"]) for s in rec["answer"]] or \
            [rsn.point("Nothing in the facts answers it", rec["new_facts"] or [f"{self.doc}#asks[{self.aid}]"])]
        if j is not None:
            because.append(rsn.point(f"jev: {j['status'].replace('_', ' ')} (answers it fully {j['answers']:.2f}), "
                                     f"rests on what it cites {j['grounded']:.2f}", cites or [f"{self.doc}#asks[{self.aid}]"]))
        elif rec["answer"]:
            because.append(rsn.point(f"Not checked by jev: {why}", cites))
        gaps, gaps_why, gaps_p = getattr(self, "_gaps_note", ([], None, {}))
        if gaps:
            ref = [f"{self.doc}#asks[{self.aid}]"]
            said = {"no_source": "no source found", "unconfirmed": "sources found, none confirms it",
                    "not_searched": "not looked into yet", None: "not checked"}
            because.append(rsn.point("Still missing: " + "; ".join(
                f"{g['text']}: {said[g['cause']]}" + (f" (jev {gaps_p[g['text']]:.2f} that a source speaks to it)"
                                                      if g["text"] in gaps_p else "") for g in gaps)
                + (f". Not checked by jev: {gaps_why}" if gaps_why else ""), ref))
        rejected = [rsn.rej("state what the facts do not hold",
                            "every sentence cites what it rests on and states no figure it does not hold")]
        if dropped:
            rejected.append(rsn.rej(f"keep the {len(dropped)} sentence(s) that failed the cite check",
                                    "; ".join(d for d in dropped if d)[:300]))
        where = "its own section" if not rec["in_section"] else LENS_TITLES.get(rec["lens"], rec["lens"])
        how = f"searched, {len(rec['new_facts'])} new fact(s)" if rec["searched"] else "from the facts already here"
        r = rsn.make(f"{ {'answered': 'Answered', 'partial': 'Partly answered', 'not_found': 'Could not answer'}[rec['status']] } "
                     f"“{self.question[:100]}” in {where} ({how}).", because,
                     rsn.certainty(level, "the lowest derived confidence of what the answer cites"),
                     "new facts land on the question, or a cited fact is corrected or excluded",
                     rejected=rejected,
                     attention={"partial": "It only partly answers the question.",
                                "not_found": "Nothing found answers the question."}.get(rec["status"]))
        return decision(self.doc, did, "edit", self.handler, "ask_research", "", [f"asks[{self.aid}]"], cites,
                        reasoning=r, fields_changed=["asks"])
