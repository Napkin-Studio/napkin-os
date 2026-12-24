"""research: one research call per lens x market, facts extracted from the
sources by the model, checked, tiered, merged, written to the layers, pinned.

Per unit (lens, market):
  0. reuse — the layers already hold fresh active facts for this lens and
     market (the category layer is shared): pin those, no research call;
  1. the research port returns sources with verbatim excerpts;
  2. each source is tiered by the domain policy and recorded in the layer;
  3. ONE structured-output call extracts facts, each with the exact quote and
     the source it came from. A fact whose quote is not in that source's
     excerpts, or whose number is not in its quote, is rejected. Facts are
     named by the measure list (napkin/measures.py, the list the layers
     enforce): a name the model invents is rewritten through the list's
     synonyms; a fact that still fits no measure (or not its units or
     qualifier) is never written to the layers — the merge keeps it in the
     document as a note carrying the fact and proposes its measure;
  4. a unit that fails (timeout, upstream error, invalid output) becomes a gap
     carrying its error — never a silent success.
The client's own material (the documents attached to the campaign) is read
as a source like any web page, at tier primary, and counts as high
confidence on its own (rules/confidence.py): its excerpts go to the same
extraction call, under the same quote check. A fact that rests on it is the
client's: it is written to the brand layer, client-confidential, and never to
the shared category layer. Where it and the web disagree, the merge opens a
contest like any other, and a person picks.
Then, across units: the merge by entity + key + market (contests for
disagreements, nothing picked), D1 — every fact is appended to the layers with
the merge decision FIRST, then pinned from the row the layer returns; a write
the layers refuse becomes a note, never a halted job —, and coverage per
market and merged.
"""

from __future__ import annotations

import datetime as _dt
import logging
import re
import threading
import time as _time
from concurrent.futures import ThreadPoolExecutor, TimeoutError as FuturesTimeout

from .. import marks
from ..doc import (CONF, ISO_3166, LENS_NAMESPACE, LENSES, LICENCE_RANK, ctx_data, ctx_decisions, ctx_facts, decision,
                   field_value, lens_of_key, market_list, read_of)
from ..layers import layer_source_record, origin_uri
from ..layers.http import LayersError
from ..measures import BY_NAME, MEASURES, SYNONYM, UNITS as MEASURE_UNITS
from ..metrics import UNIT, emit
from ..in_words import why_in_words
from ..rules import merge as merge_rules
from ..rules.confidence import coverage_of, fact_confidence, merge_coverage
from ..rules.figures import quote_supports, usable_number, usable_value, whole_quote
from ..rules.quotes import verbatim
from ..rules.tiering import registrable, tier_for
from ..util import bad, iso, lid, slug, today, uid
from .. import origin, reasoning as rsn

log = logging.getLogger("napkin.research")
# How much of the client's material one extraction call reads: excerpts of at
# most EXCERPT characters, at most MATERIAL_CHARS from one document and
# MATERIALS_CHARS from all of them.
EXCERPT, MATERIAL_CHARS, MATERIALS_CHARS = 1500, 40_000, 80_000


def material_excerpts(text: str, cap: int = MATERIAL_CHARS) -> list[str]:
    """The document's paragraphs as excerpts, long ones split at sentence ends, in order."""
    out, total = [], 0
    for para in re.split(r"\n\s*\n", text):
        para = para.strip()
        while para:
            piece = para
            if len(piece) > EXCERPT:
                cut = max(piece.rfind(". ", 0, EXCERPT), piece.rfind("\n", 0, EXCERPT))
                piece = piece[:cut + 1] if cut > EXCERPT // 3 else piece[:EXCERPT]
            para = para[len(piece):].strip()
            if total + len(piece) > cap:
                return out
            out.append(piece.strip())
            total += len(piece)
    return out


# The standing question each lens asks (Planner Research Taxonomy, panel 3),
# and the measures it wants (names on the measure list, napkin/measures.py) —
# the wanted measures become gaps when not found.
LENS_QUESTIONS = {
    "market_structure": ("Who is in the market and how big is it: players, shares, size, growth, consolidation.",
                         ["size_value", "size_volume", "value_growth_yoy", "player_share"]),
    "brands_positioning": ("What each brand claims and stands for: lines, assets, launches, agency moves.",
                           ["claim", "launch", "awareness_prompted"]),
    "consumer_culture": ("Who buys and what is moving: segments, attitudes, cultural tensions.",
                         ["attitude_share", "barrier", "segment_share"]),
    "category_codes": ("The conventions of advertising in the category: what every ad does, what is worn out.",
                       ["dominant_code", "worn_out_code"]),
    "rhythm_moments": ("When it happens: seasonal peaks, cycles, launch windows, events the category plans around.",
                       ["key_moment", "period_share_of_sales"]),
    "media_spend": ("Where the money goes: channels, share of spend, attention costs.",
                    ["adspend_total", "channel_share", "share_of_voice"]),
    "regulation_clearance": ("What you cannot say: codes, substantiation, mandatory copy, incentives and rules.",
                             ["code_applies", "mandatory_copy", "grant"]),
    "effectiveness_evidence": ("What has worked before: award cases, evidence on long vs short, share of voice.",
                               ["case", "case_result"]),
}
# The units the extraction may answer in: every unit a measure allows, and a few
# more a fact outside the list may need (it is proposed with its unit).
UNITS = list(dict.fromkeys(["proportion", "eur", "gbp", "usd", "count", "units", "date", "text", "years", "months",
                            "km", "kwh", "code", "boolean", *MEASURE_UNITS]))
NUMERIC_UNITS = ("proportion", "eur", "gbp", "usd", "count", "units", "km", "kwh")
# A growth rate can fall, or more than double, but no category grows a thousandfold in a year.
MAX_RATE = 1000
UNLISTED = "not on the measure list: proposed"
# a fact resting on a part marked Confidential (no_layers) is kept in the document, never filed or proposed
KEPT_OUT_WRITE = "kept out of the knowledge layers: it rests on a part marked Confidential"
KEPT_OUT_PROPOSE = ": kept here, not proposed (it rests on a part marked Confidential)"
# a value for an earlier year than the one the merge lets stand (rules/merge.py latest_year)
EARLIER = "an earlier year of a measure that has a value for {year}: kept here as history, not pinned"

SYSTEM = """You extract facts for an advertising agency's research layer from web sources.
You are given ONE research lens and ONE market, the campaign's subject brand, comparators and
category leaves, and sources with verbatim excerpts. Extract only facts an excerpt states.
Each fact: what it is about (the category, the subject brand, or a named comparator), and its
key_suffix: the measure it is, never the period (the lens namespace is added for you; the period
goes in as_of). The input lists this lens's `measures`: each has a name, a definition, the units it
allows and the kind of qualifier it takes. When a fact is one of them, use exactly that name as
key_suffix and one of its units. When the measure's qualifier is not "none", add a dot and what this
row is about (the player, channel, segment, moment, statement, rule, body, wider market, metric or
campaign) in short lowercase words joined by underscores: player_share.aldi, channel_share.tv,
penetration.18_34, top_n_share.top_5. When it is "none", add nothing. A measure whose cardinality is
"many" is a list: give each item as its own fact. A fact that fits no listed measure is named x_ and a
short snake_case name (x_share_of_volume): it is kept for a planner, not filed. The value (a number, a short
text, or a boolean), its unit, as_of (the date the figure describes or was published,
YYYY-MM-DD, never in the future, or null), whether it is specific to this market, and the
evidence: the source_id and the exact quote from that source's excerpts (character for
character). Numbers: a percentage is a proportion between 0 and 1; money in the currency
stated (eur / gbp / usd), as a plain number. Never compute, convert beyond that, or use
outside knowledge. List the wanted facts you could not find in not_found.
Some sources are the client's own documents (kind "client_material"): read them exactly as the web
sources, with the same evidence rule. Statements are facts too: what a brand claims or stands for, a habit, an occasion, a cultural tension,
a moment in the calendar, a rule. Give each as value_text (a short phrase in the source's own terms,
unit "text"), one fact per item, with the quote it rests on. When `focus` is given, it is what the brief
needs from this lens: extract what answers it first."""


def _obj(props: dict) -> dict:
    return {"type": "object", "additionalProperties": False, "required": list(props), "properties": props}


def facts_schema(categories: list[str], competitors: list[str]) -> dict:
    return _obj({
        "facts": {"type": "array", "items": _obj({
            "about": {"type": "string", "enum": ["category", "subject", "competitor"]},
            "category": {"anyOf": [{"type": "string", "enum": categories}, {"type": "null"}]},
            "competitor": {"anyOf": [{"type": "string", "enum": competitors or ["(none)"]}, {"type": "null"}]},
            "key_suffix": {"type": "string"},
            "value_number": {"anyOf": [{"type": "number"}, {"type": "null"}]},
            "value_text": {"anyOf": [{"type": "string"}, {"type": "null"}]},
            "value_boolean": {"anyOf": [{"type": "boolean"}, {"type": "null"}]},
            "unit": {"type": "string", "enum": UNITS},
            "as_of": {"anyOf": [{"type": "string"}, {"type": "null"}]},
            "market_specific": {"type": "boolean"},
            "evidence": {"type": "array", "items": _obj({"source_id": {"type": "string"},
                                                         "quote": {"type": "string"}})},
        })},
        "not_found": {"type": "array", "items": {"type": "string"}},
    })


DISCOVER_SYSTEM = """You find the main brands that compete in a category, for an advertising agency's research.
You are given the category, ONE market, the client's own brand (never list it) and web sources with
verbatim excerpts. List the brands the excerpts name as players in this category in this market: leaders,
challengers and new entrants. Each brand: its name as the source writes it (a brand, not a retailer, a
parent company or a product line), and the evidence: the source_id and the exact quote from that source's
excerpts (character for character) that names it. Never use outside knowledge: a brand no excerpt names is
not listed. When `question` is given, it is what the person asked: list the brands that compete in what it
asks about (a product type, a format, a segment) ahead of the wider category's. At most eight, the most
prominent first."""

# How many players research brings in when nobody named the comparators (F11, UAT round 4).
DISCOVER_MAX = 5


def players_schema() -> dict:
    return _obj({"players": {"type": "array", "items": _obj({
        "name": {"type": "string"},
        "evidence": {"type": "array", "items": _obj({"source_id": {"type": "string"}, "quote": {"type": "string"}})},
    })}})


def brand_ref_of(name: str) -> str | None:
    """brand/<slug> for a discovered player, in the document's ref shape (letters, digits, hyphens)."""
    s = slug(name)
    return f"brand/{s}" if s and re.fullmatch(r"[a-z0-9][a-z0-9-]*", s) else None


def checked_players(raw: dict, by_sid: dict, subject_name: str | None, limit: int = DISCOVER_MAX) -> list[dict]:
    """The players a discovery answer may name: each quoted verbatim from a source this run read, the
    name in its quote, never the client's own brand, one per brand, at most `limit`. Every rejected
    answer is simply left out: discovery only proposes, a planner confirms."""
    own = slug(subject_name or "")
    out, seen = [], set()
    for p in raw.get("players") or []:
        name = re.sub(r"\s+", " ", str(p.get("name") or "")).strip()
        ref = brand_ref_of(name)
        if not name or len(name) > 60 or not ref or ref in seen:
            continue
        if own and (slug(name) == own or own in slug(name) or slug(name) in own):
            continue
        quotes = {}
        for ev in p.get("evidence") or []:
            s = by_sid.get(ev.get("source_id"))
            if not s:
                continue
            q = next((verbatim(x, ev.get("quote", "")) for x in s["excerpts"] if verbatim(x, ev.get("quote", ""))),
                     None)
            if q and name.lower() in q.lower():
                quotes.setdefault(s["sid"], q)
        if not quotes:
            continue
        seen.add(ref)
        out.append({"ref": ref, "name": name, "sources": list(quotes), "quotes": quotes})
        if len(out) >= limit:
            break
    return out


def validate_research(clan: dict, inp: dict):
    """The synchronous checks (400s) before any job is started."""
    data = ctx_data(clan)
    lenses = inp.get("lenses", LENSES)
    if not isinstance(lenses, list) or not lenses or any(l not in LENSES for l in lenses):
        raise bad(f"input.lenses must be a non-empty list of lens ids from {LENSES}")
    lenses = [l for l in LENSES if l in lenses]
    markets = inp.get("markets")
    if markets is None:
        markets = field_value(data, "markets")
        if not markets:
            raise bad("campaign.markets is absent and input.markets not given: research cannot run (gate research)")
    if not isinstance(markets, list) or not markets or any(not isinstance(m, str) or m not in ISO_3166
                                                           for m in markets):
        raise bad("markets must be ISO 3166-1 alpha-2 codes (the UK is GB)")
    markets = list(dict.fromkeys(markets))
    cats = field_value(data, "categories")
    if not cats or not isinstance(cats, list):
        raise bad("campaign.categories is absent: research cannot run (gate research)")
    return lenses, markets, cats[:2]


QUERY_LIMIT = 480  # the research port refuses a question over 500 characters (peripherals.md section 2)


def search_question(question: str, cat_names: list[str], market: str, brand: str | None, comparators: list[str],
                    focus: str | None = None) -> str:
    """The question sent to the research port. Comparators are added whole and in order until the next
    one would pass QUERY_LIMIT; they only steer the search, and fact extraction still sees every one.
    A brand or category name long enough to break the limit on its own is cut, never sent over.
    `focus`: what the brief needs from this unit, kept ahead of the comparators."""
    def base(cats):
        return (f"{question} Category: {', '.join(cats)}. Market: {market_list([market])} ({market})."
                + (f" Brand: {brand}." if brand else "")
                + (f" What the brief needs: {focus}" if focus else ""))
    head = base(cat_names)
    if len(head) > QUERY_LIMIT:
        head = base(cat_names[:1])
    if len(head) > QUERY_LIMIT:
        return head[:QUERY_LIMIT].rsplit(" ", 1)[0]
    fitted: list[str] = []
    for name in comparators:
        if len(f"{head} Comparators: {', '.join(fitted + [name])}.") > QUERY_LIMIT:
            break
        fitted.append(name)
    return f"{head} Comparators: {', '.join(fitted)}." if fitted else head


def _date_ok(s) -> bool:
    return isinstance(s, str) and re.fullmatch(r"\d{4}-\d{2}-\d{2}", s) is not None


class Researcher:
    """One research_lens run (or start_campaign's research stage)."""

    def __init__(self, doc, base, clan, handler, caps, lenses, markets, cats, pairs=None, reuse_days=30,
                 concurrency=4, seed=None, competitors=None, subject=None, materials=None, question_first=False,
                 discover=False, skip_urls=()):
        self.doc, self.base, self.clan, self.handler, self.caps = doc, base, clan, handler, caps
        # pages a person's question already read (searched again with a pointer): the research port cannot
        # exclude URLs, so they are dropped from what comes back before anything is read or pinned
        self.skip_urls = set(skip_urls or ())
        self.skipped_urls = []
        # what the web searches cost, as the research service reports it (trace.cost_usd); None when none says
        self.search_costs = []
        # the person's own words: not a source, but what the players' search asks about (UAT round 4, #303)
        self.prompt = next((m.text.strip() for m in materials or [] if getattr(m, "kind", "") == "prompt"
                            and isinstance(getattr(m, "text", None), str) and m.text.strip()), None)
        # the client's documents with readable text (the person's prompt is not a source)
        self.materials = [m for m in materials or [] if getattr(m, "kind", "") != "prompt"
                          and isinstance(getattr(m, "text", None), str) and m.text.strip()]
        self._mat_srcs, self._mat_lock = None, threading.Lock()
        # a person's question searched for: the question leads the query, the lens is context
        self.question_first = question_first
        self.read_sources = []  # every source the run read (web and material), with its excerpts: a question's gaps
        self.data = ctx_data(clan)
        self.lenses, self.markets, self.cats = lenses, markets, cats
        self.pairs = [(l, m) for l in lenses for m in markets if pairs is None or (l, m) in pairs]
        self.reuse_days, self.concurrency = reuse_days, concurrency
        self.seed = seed if seed is not None else base
        held_brand = field_value(self.data, "brand")
        self.subject = held_brand if isinstance(held_brand, dict) and held_brand.get("ref") else None
        self.comps = [c for c in (field_value(self.data, "competitor_set") or [])
                      if isinstance(c, dict) and c.get("ref")]
        # a caller without a campaign (Brief Maker's plan) names the brand and its competitors itself (until
        # 2026-10-19 the campaign's brand shadowed this argument, so a brief's own brand was never the subject)
        if isinstance(subject, dict) and subject.get("ref") and not self.subject:
            self.subject = subject
        for c in competitors or []:
            if isinstance(c, dict) and c.get("ref") and c["ref"] not in {x["ref"] for x in self.comps}:
                self.comps.append(c)
        self.leaf_names = {l["code"]: l["name"] for l in caps.layers.leaves()}
        # Nobody named the comparators: research finds the category's main players itself (owner, 2026-11-24,
        # UAT round 4 F11), before the units run, so every lens searches and extracts with them. They are
        # proposed in campaign.competitor_set, never confirmed: a planner removes any that does not compete.
        self.discover = bool(discover) and not self.comps and "brands_positioning" in lenses
        self.discovered: list[dict] = []
        self.discovery_srcs: list[dict] = []  # the pages the players were found on, read again by the brands lens
        self.done = 0
        self.hits = []
        self._rows: dict = {}
        self._row_recs: dict = {}  # source records of every layer row pinned (by `_pin`), by id
        self._rows_lock = threading.Lock()
        # Confidential (no_layers, marks.py): a part a person marked is never written to the knowledge layers.
        # The research may still read it and a model may still see it; what it gives stays in this document.
        self._chain = ctx_decisions(clan)
        self._doc_no_layers = marks.excluded(self._chain, doc, None, "layers", self.data)
        self._unfiled_sids: set = set()   # sources of marked materials, never recorded in the layers
        self._no_layer_idents = {(f.get("entity"), f.get("key"), f.get("market")) for f in ctx_facts(clan)
                                 if marks.excluded(self._chain, doc, f"facts[{f.get('id')}]", "layers", self.data)}

    def _material_no_layers(self, m) -> bool:
        return self._doc_no_layers or marks.excluded(self._chain, self.doc, f"materials[{m.id}]", "layers", self.data)

    def kept_out_of_layers(self, c: dict) -> bool:
        """Whether a candidate fact may not be written to the layers (nor its measure proposed): the document is
        marked no_layers, it rests on a marked material, or a marked pin already holds its entity, key and market."""
        return (self._doc_no_layers or any(s in self._unfiled_sids for s in c.get("sources") or [])
                or (c.get("entity"), c.get("key"), c.get("market")) in self._no_layer_idents)

    def _entity_rows(self, layer: str, entity: str) -> list[dict]:
        """Every current row the layers hold for an entity, read once per job. The reuse check of every lens and
        market reads from this; nothing is written to the layers until the merge, so it cannot go stale in the run."""
        with self._rows_lock:
            if (layer, entity) not in self._rows:
                self._rows[(layer, entity)] = self.caps.layers.facts(layer, entity)
            return self._rows[(layer, entity)]

    # -- entities --------------------------------------------------------------
    def entities(self):
        """(entity ref, layer) this run may write about."""
        out = [("category/" + c, "category") for c in self.cats]
        if self.subject:
            out.append((self.subject["ref"], "brand"))
        out += [(c["ref"], "category") for c in self.comps]
        return out

    # -- the client's material, as sources ---------------------------------------
    def material_sources(self) -> list[dict]:
        """Each attached document as a source: recorded once in the layer (tier
        primary, client-confidential, visible to this agency only), read as excerpts."""
        with self._mat_lock:
            if self._mat_srcs is not None:
                return self._mat_srcs
            out, left = [], MATERIALS_CHARS
            for m in self.materials:
                ex = material_excerpts(m.text, min(MATERIAL_CHARS, left))
                if not ex:
                    break
                left -= sum(len(x) for x in ex)
                if sum(len(x) for x in ex) < len(m.text.strip()) - 200:
                    log.info("research: read the first %d of %d characters of %s", sum(len(x) for x in ex),
                             len(m.text), m.name)
                sha = str(m.sha or "")
                uri = f"material:{sha}"
                rec = {"uri": uri, "publisher": "Your material", "title": m.name, "tier": "primary",
                       "domain": f"material-{sha[7:19] or slug(m.name)}", "licence": "client-confidential",
                       "retrieved_at": today(), "published_at": None}
                if self._material_no_layers(m):
                    # marked Confidential (no_layers): read, never recorded in the layers; its id is this run's own
                    sid = lid("src_", self.doc, "unfiled-material", uri, n=20)
                    self._unfiled_sids.add(sid)
                else:
                    sid = self.caps.layers.add_source(rec)
                out.append({"sid": sid, "url": uri, "publisher": rec["publisher"], "title": m.name, "tier": "primary",
                            "domain": rec["domain"], "licence": "client-confidential", "retrieved_at": today(),
                            "published_at": None, "excerpts": ex, "material": m.id})
                self.hits.append({"id": sid, "scope": "brand", "source": uri})
            self._mat_srcs = out
            return out

    # -- the category's players, when nobody named them -----------------------------
    def _record_sources(self, res: dict, scope: str = "category") -> list[dict]:
        """The research port's sources, recorded in the layer, with what the run needs of each."""
        srcs = []
        for s in res["sources"]:
            if not _date_ok(s["retrieved_at"]) or s["retrieved_at"] > today():
                s = dict(s, retrieved_at=today())
            if s["published_at"] and not _date_ok(s["published_at"]):
                s = dict(s, published_at=None)
            tier = tier_for(s["url"])
            sid = self.caps.layers.add_source({"uri": s["url"], "publisher": s["publisher"], "title": s["title"],
                                               "tier": tier, "domain": registrable(s["url"]), "licence": "open",
                                               "retrieved_at": s["retrieved_at"],
                                               "published_at": s["published_at"]})
            srcs.append(dict(s, sid=sid, tier=tier, domain=registrable(s["url"]), licence="open"))
            self.hits.append({"id": sid, "scope": scope, "source": s["url"]})
        return srcs

    def discovery_queries(self, market: str) -> list[str]:
        """The players' searches, best first: the person's own question when there is one (what they asked
        about: "surface-cleaning spray", "refill"), then the category's name. On UAT (2026-11-25) the category
        alone ("Laundry and cleaning", from the client's roster row) found one fabric-care page and one fabric
        softener, for a question about refill surface sprays."""
        cat_names = [self.leaf_names.get(c, c) for c in self.cats]
        tail = f" Leading brands in {market_list([market])} ({market}): the leaders and challengers, and what each claims."
        out = []
        if self.prompt:
            ask = re.sub(r"\s+", " ", self.prompt)
            room = QUERY_LIMIT - len(tail)
            if len(ask) > room:
                ask = ask[:room].rsplit(" ", 1)[0]
            out.append(ask + tail)
        q = (f"Leading brands in {', '.join(cat_names)} in {market_list([market])} ({market}): who competes, "
             f"the leaders and challengers, and what each brand claims.")
        out.append(q[:QUERY_LIMIT].rsplit(" ", 1)[0] if len(q) > QUERY_LIMIT else q)
        return out

    def discover_players(self) -> list[dict]:
        """Find the category's main brands in the first market and add them as comparators (refs
        brand/<slug>). The person's question is searched first; the category's name too when that found fewer
        than two. Only names a source this run read states are kept (`checked_players`). The pages they were
        found on are read again by the brands lens, so a fact about each can be pinned from them. A failed
        search or answer leaves the run as it was, said in the run log: it never stops the research."""
        market = self.markets[0]
        cat_names = [self.leaf_names.get(c, c) for c in self.cats]
        brand = self.subject["name"] if self.subject else None
        found: list[dict] = []
        for query in self.discovery_queries(market):
            if len(found) >= 2:
                break
            try:
                res = self.caps.research.search(query, "brands_positioning", market, entity=None,
                                                category=self.cats[0])
                srcs = [s for s in self._record_sources(res)
                        if s["sid"] not in {x["sid"] for x in self.discovery_srcs}]
                if not srcs:
                    continue
                self.discovery_srcs += srcs
                payload = {"categories": cat_names, "market": market, "client_brand": brand,
                           "question": self.prompt,
                           "sources": [{"source_id": s["sid"], "url": s["url"], "publisher": s["publisher"],
                                        "title": s["title"], "excerpts": s["excerpts"]} for s in srcs]}
                raw = self.caps.model.structured("discover_players", DISCOVER_SYSTEM, payload, players_schema(),
                                                 max_tokens=2000)
                have = {p["ref"] for p in found}
                found += [p for p in checked_players(raw, {s["sid"]: s for s in srcs}, brand)
                          if p["ref"] not in have][:DISCOVER_MAX - len(found)]
            except Exception as e:  # noqa: BLE001 - discovery only adds comparators; the lenses still run without
                log.warning("research: finding the category's players failed: %s", e)
                self.caps.runlog.note("discover_players_failed", error=str(e)[:200])
        emit("discover_players", market=market, found=len(found), job=self.caps.attribution.get("job"))
        self.caps.runlog.note("discover_players", found=[p["name"] for p in found],
                              sources=[s["url"] for s in self.discovery_srcs])
        for p in found:
            self.comps.append({"ref": p["ref"], "name": p["name"]})
        self.discovered = found
        return found

    def competitor_patch(self, facts_append: list[dict], t_now: str) -> tuple[dict, list[dict], list[dict]]:
        """(campaign.competitor_set proposed from the players research found, its decisions, a gap for each
        player found that nothing was pinned about). The proposal holds only players this run pinned a fact
        about, so it rests on facts (origin proposed needs fact_ids). A player with none is never dropped
        silently: it is a gap in the brands section naming it and where it was found, for a planner to add.
        Nothing when research found no player, or the document already names comparators."""
        if not self.discovered or (self.data.get("campaign") or {}).get("competitor_set"):
            return {}, [], []
        pinned = facts_append + [f for f in ctx_facts(self.clan) if f.get("id")]
        market = self.markets[0]
        by_sid = {s["sid"]: s for s in self.discovery_srcs}
        kept, prov, dropped, gaps = [], {}, [], []
        for p in self.discovered:
            ids = list(dict.fromkeys(f["id"] for f in pinned if f.get("entity") == p["ref"]))
            if ids:
                kept.append({"ref": p["ref"], "name": p["name"]})
                prov[p["ref"]] = {"origin": "proposed", "fact_ids": ids}
                continue
            dropped.append(p["name"])
            sid, quote = next(iter(p["quotes"].items()))
            where = by_sid.get(sid, {})
            gaps.append({"id": lid("gap_", self.doc, p["ref"], "found-by-research", market),
                         "key": f"{p['ref']}:{LENS_NAMESPACE['brands_positioning']}.claim", "lens": "brands_positioning",
                         "market": market, "searched": f"what {p['name']} claims in {market_list([market])}",
                         "sources_tried": [where.get("url") or sid],
                         "note": (f"Found by research as a player in the category ({where.get('publisher') or 'a source'}: "
                                  f"\"{quote[:160]}\"), but no fact about it passed the checks yet. Add it as a "
                                  f"comparator if the client competes with it.")[:300]})
        did = uid("d_", self.doc, self.seed, "discover-players", [p["ref"] for p in self.discovered])
        names = ", ".join(p["name"] for p in kept)
        left = ", ".join(dropped)
        found_pts = [rsn.point(f"{p['name']} is named as a player in the category", prov[p["ref"]]["fact_ids"])
                     for p in kept]
        left_pt = [rsn.point(f"Found, with nothing pinned about them yet: {left}",
                             [f"{self.doc}#selection.gaps[{g['id']}]" for g in gaps])] if dropped else []
        reasoning = rsn.make(
            f"Found by research: proposed {names} as the comparators, to confirm." if kept else
            f"Found by research: {left}, named in the category; nothing about them was pinned, so none is proposed "
            f"yet.",
            found_pts + left_pt,
            rsn.certainty("medium" if kept else "low", "found by research, not named by anyone; to confirm"),
            "a planner removes, adds or confirms them",
            rejected=[rsn.rej("leave the comparators empty",
                              "the brands lens then searches only the client's own brand, and a new "
                              "brand has nothing written about it yet (UAT round 4 F11)")],
            attention="Found by research: check these are the brands the client competes with.")
        targets = (["campaign.competitor_set"] if kept else []) + [f"selection.gaps[{g['id']}]" for g in gaps]
        all_ids = list(dict.fromkeys(i for v in prov.values() for i in v["fact_ids"]))
        d = decision(self.doc, did, "edit", self.handler, "discover_players", reasoning["decided"], targets, all_ids,
                     timestamp=t_now, reasoning=reasoning,
                     fields_changed=(["campaign.competitor_set"] if kept else []) + (["selection.gaps"] if gaps else []))
        if not kept:
            return {}, [d], gaps
        env = {"value": kept, "origin": "proposed", "gate": "none", "fact_ids": all_ids, "decision": did}
        if len(kept) > 1:
            env["item_provenance"] = prov
        return {"competitor_set": env}, [d], gaps

    # -- one unit ----------------------------------------------------------------
    def unit(self, lens: str, market: str, focus: str | None = None) -> dict:
        """One lens x market unit (see `_unit`); its outcome goes to the run ledger."""
        t0 = _time.monotonic()
        tok = UNIT.set(f"{lens}/{market}")
        try:
            u = self._unit(lens, market, focus)
        finally:
            UNIT.reset(tok)
        emit("unit", lens=lens, market=market, secs=round(_time.monotonic() - t0, 2), reused=u["reused"],
             sources=len(u["sources"]), facts=len(u["cands"]) - u["reused"], gaps=len(u["gaps"]), error=u["error"],
             job=self.caps.attribution.get("job"))
        return u

    def _unit(self, lens: str, market: str, focus: str | None = None) -> dict:
        ns = LENS_NAMESPACE[lens]
        u = {"lens": lens, "market": market, "cands": [], "gaps": [], "reused": 0, "sources": [], "error": None,
             "queries": []}
        # 0. reuse what the layers already hold, fresh
        cutoff = (_dt.date.today() - _dt.timedelta(days=self.reuse_days)).isoformat()
        for entity, layer in self.entities():
            for row in self._entity_rows(layer, entity):
                if not (row["key"] == ns or row["key"].startswith(ns + ".")):
                    continue  # another lens's facts
                if row["status"] != "active" or row["retrieved_at"] < cutoff:
                    continue
                if row["market"] != market:
                    continue  # a fact naming no market comes back for every market; it says nothing about this one
                if not usable_value(row["value"]):
                    continue  # an absurd number stored before the check existed is not reused: research runs again
                u["cands"].append(self._cand_from_row(row, lens, market))
                u["reused"] += 1
        mats = self.material_sources() if self.materials else []
        fresh = bool(u["reused"]) and not focus  # a focused ask (what the brief needs) searches even when facts are fresh
        if fresh:
            self.hits += [{"id": c["row"]["id"], "scope": c["layer"], "source": c["row"]["origin"]} for c in u["cands"]]
            if not mats:
                return u
        # 1. research (the web, unless the layers' facts are fresh), and the client's material
        brand = self.subject["name"] if self.subject else None
        cat_names = [self.leaf_names.get(c, c) for c in self.cats]
        question, wanted = LENS_QUESTIONS[lens]
        srcs = []
        # the pages the players were found on: the brands lens reads them too, so a fact about each player
        # can be pinned even when its own search comes back empty (UAT 2026-11-25: 0 sources, nothing pinned)
        found_on = [s for s in self.discovery_srcs if lens == "brands_positioning" and market == self.markets[0]]
        if not fresh:
            srcs = self._search(u, lens, market, focus, brand, cat_names, question, wanted, mats or found_on)
            if srcs is None:
                return u
        srcs = srcs + [s for s in found_on if s["sid"] not in {x["sid"] for x in srcs}] + mats
        u["sources"] = srcs
        if not srcs:
            for w in wanted[:2]:
                u["gaps"].append(self._gap(lens, market, w, tried=u["queries"]))
            return u
        return self._extract(u, lens, market, focus, brand, question, wanted, srcs)

    def _search(self, u, lens, market, focus, brand, cat_names, question, wanted, mats):
        """The web sources for one unit, recorded in the layer; None when the search failed
        and there is no material to read instead (the unit is then a gap)."""
        if self.question_first and focus:
            query = (f"{focus} Market: {market_list([market])} ({market})."
                     + (f" About: {brand}, in {', '.join(cat_names)}." if brand else f" Category: {', '.join(cat_names)}."))
            if len(query) > QUERY_LIMIT:
                query = query[:QUERY_LIMIT].rsplit(" ", 1)[0]
        else:
            query = search_question(question, cat_names, market, brand,
                                    [c["name"] for c in self.comps if c.get("name")], focus=focus)
        try:
            res = self.caps.research.search(query, lens, market, entity=self.subject["ref"] if self.subject else None,
                                            category=self.cats[0])
        except Exception as e:
            u["error"] = str(e)
            u["failed"] = ("search", "the web search took too long" if "timed out" in str(e)
                           else "the web search did not answer")
            u["gaps"].append(self._gap(lens, market, wanted[0], note=f"research failed: {e}"))
            return [] if mats else None  # the client's material is still read
        u["queries"] = res["trace"]["queries"] or [query]
        cost = (res.get("trace") or {}).get("cost_usd")
        if isinstance(cost, (int, float)):
            self.search_costs.append(float(cost))
        if self.skip_urls:
            drop = [x["url"] for x in res["sources"] if x.get("url") in self.skip_urls]
            if drop:
                self.skipped_urls += drop
                res = dict(res, sources=[x for x in res["sources"] if x.get("url") not in self.skip_urls])
        return self._record_sources(res)

    def _extract(self, u, lens, market, focus, brand, question, wanted, srcs):
        # 3. the model extracts; the rules check
        ns = LENS_NAMESPACE[lens]
        comp_names = [c["name"] for c in self.comps]
        payload = {"lens": lens, "lens_question": question, "key_namespace": ns, "wanted": wanted, "focus": focus,
                   "measures": [{"name": m["name"], "definition": m["definition"], "units": m["units"],
                                 "qualifier": m["qualifier"], "cardinality": m["cardinality"]}
                                for m in MEASURES[lens]],
                   "market": market, "subject_brand": brand, "comparators": comp_names,
                   "categories": [{"code": c, "name": self.leaf_names.get(c, c)} for c in self.cats],
                   "sources": [{"source_id": s["sid"], "kind": "client_material" if s.get("material") else "web",
                                "url": None if s.get("material") else s["url"], "publisher": s["publisher"],
                                "title": s["title"], "published_at": s["published_at"], "excerpts": s["excerpts"]}
                               for s in srcs]}
        try:
            raw = self.caps.model.structured("extract_facts", SYSTEM, payload, facts_schema(self.cats, comp_names),
                                             max_tokens=8000)
        except Exception as e:
            u["error"] = str(e)
            u["failed"] = ("read", why_in_words(e))
            u["gaps"].append(self._gap(lens, market, wanted[0], tried=[s["url"] for s in srcs],
                                       note=f"fact extraction failed: {e}"))
            return u
        by_sid = {s["sid"]: s for s in srcs}
        for f in raw.get("facts") or []:
            c = self._check(f, lens, market, by_sid)
            if c:
                u["cands"].append(c)
        if all(s.get("material") for s in srcs):
            return u  # only the client's material was read: what it does not say is not a gap of the lens
        found = {c["key"].split(".", 1)[1].split(".")[0] for c in u["cands"]  # a qualified name counts as its measure
                 if c.get("listed", True)}
        for w in (raw.get("not_found") or []):
            w = re.sub(r"[^a-z0-9_]+", "_", str(w).lower()).strip("_")
            if w and w in wanted and w not in found:
                u["gaps"].append(self._gap(lens, market, w, tried=[s["url"] for s in srcs]))
        if not any(c.get("listed", True) for c in u["cands"]) and not u["gaps"]:
            u["gaps"].append(self._gap(lens, market, wanted[0], tried=[s["url"] for s in srcs],
                                       note="the sources held nothing on the measure list that passed the quote "
                                            "check" if u["cands"] else
                                       "the sources held nothing that passed the quote check"))
        return u

    def _cand_from_row(self, row, lens, market) -> dict:
        return {"entity": row["entity"], "key": row["key"], "market": row["market"], "value": row["value"],
                "unit": row["unit"], "as_of": row["as_of"], "retrieved_at": row["retrieved_at"],
                "layer": row["layer"], "lens": lens, "run": f"{lens}/{market}", "sources": list(row["sources"]),
                "records": row["source_records"], "method": row.get("method") or "report", "row": row,
                "quotes": _row_quotes(row)}

    def _check(self, f: dict, lens: str, market: str, by_sid: dict) -> dict | None:
        """The rules a model-extracted fact must pass. A fact that passes them is a candidate; it is `listed`
        when it is a measure on the list, in one of the measure's units, with the qualifier the measure takes
        (what the layers accept). An unlisted candidate is never written to the layers: the merge keeps it in
        the document as a note and proposes its measure for a planner."""
        about = f.get("about")
        if about == "category":
            leaf = f.get("category") or self.cats[0]
            if leaf not in self.cats:
                return None
            entity, layer = "category/" + leaf, "category"
        elif about == "subject" and self.subject:
            entity, layer = self.subject["ref"], "brand"
        elif about == "competitor":
            comp = next((c for c in self.comps if c["name"] == f.get("competitor")), None)
            if not comp:
                return None
            entity, layer = comp["ref"], "category"
        else:
            return None
        head, qual = _name_and_qualifier(f.get("key_suffix"))
        if not head:
            return None
        if (lens, head) in SYNONYM:  # a name the model invented, or the older list's, becomes the listed one
            head, fixed = SYNONYM[(lens, head)]
            qual = qualifier_slug(fixed) if fixed else qual
        unit = f.get("unit")
        if f.get("value_number") is not None:
            value = f["value_number"]
            # not a number the rules can use (infinite, not a number, or absurdly large): never a candidate,
            # so never pinned and never written to the shared layers
            if not usable_number(value) or (unit == "proportion" and abs(value) > MAX_RATE):
                return None
            if isinstance(value, float) and value.is_integer():
                value = int(value)
            # a share lies between 0 and 1; a growth rate can fall, or more than double
            if unit == "proportion" and "growth" not in head and not (0 <= value <= 1):
                return None
        elif f.get("value_boolean") is not None:
            value, unit = bool(f["value_boolean"]), "boolean"
        elif isinstance(f.get("value_text"), str) and f["value_text"].strip():
            value = f["value_text"].strip()[:300]
            if unit in NUMERIC_UNITS:
                return None  # a numeric unit needs a number
        else:
            return None
        if unit == "date" and not (isinstance(value, str) and re.match(r"\d{4}(-\d{2}(-\d{2})?)?$", value)):
            return None
        # evidence: verbatim in the named source's excerpts, and the number in the quote
        sources, quotes, retrieved = [], {}, []
        for ev in f.get("evidence") or []:
            s = by_sid.get(ev.get("source_id"))
            if not s:
                continue
            # verbatim, and taking each figure whole: "5%" cut out of "45%" is not what the page says
            q = next((w for w in (whole_quote(x, ev.get("quote", "")) for x in s["excerpts"]) if w), None)
            if not q or not quote_supports(value, unit, q):
                continue
            if s["sid"] not in sources:
                sources.append(s["sid"])
                quotes[s["sid"]] = q
                retrieved.append(s["retrieved_at"] or today())
        if not sources:
            return None
        retrieved_at = max(retrieved)
        # where the date comes from: the source stated the period, else the day it was published, else read
        as_of, as_of_from = f.get("as_of"), "stated"
        if not _date_ok(as_of):
            pub = [by_sid[s]["published_at"] for s in sources if _date_ok(by_sid[s]["published_at"])]
            as_of, as_of_from = (min(pub), "published") if pub else (retrieved_at, "read")
        if as_of > retrieved_at:
            return None  # a fact cannot be true after it was learned
        mk = market if f.get("market_specific", True) else None
        head, qual, unit, why = _on_the_list(lens, head, qual, value, unit)
        key = f"{LENS_NAMESPACE[lens]}.{head}" + (f".{qual}" if qual else "")
        if not re.fullmatch(r"[a-z0-9_]+(\.[a-z0-9_]+)*", key):
            return None
        # The client's material is the client's: a fact resting on it stays at brand scope (C3).
        confidential = any(by_sid[s].get("material") for s in sources)
        return {"entity": entity, "key": key, "market": mk, "value": value, "unit": unit, "as_of": as_of,
                "retrieved_at": retrieved_at, "layer": "brand" if confidential else layer, "lens": lens,
                "run": f"{lens}/{market}", "sources": sources, "quotes": quotes, "method": "report",
                "as_of_from": as_of_from,
                "listed": why is None, **({"unlisted_why": why} if why else {}),
                **({"confidential": True} if confidential else {}),
                "records": [{"id": s, "tier": by_sid[s]["tier"], "domain": by_sid[s]["domain"],
                             "licence": by_sid[s].get("licence") or "open", "uri": by_sid[s]["url"]} for s in sources]}

    def _gap(self, lens, market, wanted, tried=None, note=None) -> dict:
        entity = self.subject["ref"] if lens == "brands_positioning" and self.subject else "category/" + self.cats[0]
        key = f"{LENS_NAMESPACE[lens]}.{wanted}"
        g = {"id": lid("gap_", self.doc, entity, key, market), "key": f"{entity}:{key}", "lens": lens,
             "market": market, "searched": f"{wanted.replace('_', ' ')} for {entity} in {market_list([market])}",
             "sources_tried": tried or [f"research:{lens}/{market}"]}
        if note:
            g["note"] = note[:300]
        return g

    # -- the run ------------------------------------------------------------------
    def run(self, progress=None, focus=None, deadline=None):
        """`deadline` (time.monotonic()): a unit not finished by then is a gap marked out of time, and the
        run merges what finished (a person's question waits on it; features/fact-ask-time-budget.clan).
        Its thread is left to end on its own timeouts; what it finds is not used."""
        if self.discover:
            self.discover_players()
        units = []
        ex = ThreadPoolExecutor(max_workers=max(1, self.concurrency))
        try:
            futs = [(l, m, ex.submit(self.unit, l, m, focus)) for l, m in self.pairs]
            for l, m, fu in futs:
                try:
                    units.append(fu.result(timeout=None if deadline is None else max(0.0, deadline - _time.monotonic())))
                except FuturesTimeout:
                    units.append(self.out_of_time(l, m))
                self.done += 1
                if progress:
                    progress(self.done)
        finally:
            ex.shutdown(wait=deadline is None, cancel_futures=True)
        return self.merge(units)

    def out_of_time(self, lens, market) -> dict:
        """A unit the deadline cut: gaps for what it was after, carrying why, never a silent success."""
        _q, wanted = LENS_QUESTIONS[lens]
        note = "out of time: the search did not finish within the question's time budget"
        emit("unit_out_of_time", lens=lens, market=market, job=self.caps.attribution.get("job"))
        self.caps.runlog.note("unit_out_of_time", lens=lens, market=market)
        log.warning("research unit %s/%s cut by the deadline", lens, market)
        return {"lens": lens, "market": market, "cands": [], "reused": 0, "sources": [], "queries": [],
                "error": "out of time", "gaps": [self._gap(lens, market, w, note=note) for w in wanted[:2]]}

    def merge(self, units):
        doc, handler = self.doc, self.handler
        t_now = iso()
        existing = ctx_facts(self.clan)
        pinned = {(f.get("entity"), f.get("key"), f.get("market")): f for f in existing}
        pinned_ids = {f.get("id") for f in existing}
        sel = self.data.get("selection") or {}
        excluded = {e.get("fact_id") for e in (sel.get("excluded") or [])}
        open_keys = {c.get("key") for c in (sel.get("contested") or []) if c.get("status") == "open"}
        cands, unlisted = self.split_listed(units)
        merged = merge_rules.merge(cands, pinned, open_keys)
        merge_did = uid("d_", doc, self.seed, "research-merge", self.lenses, self.markets, len(self.pairs))
        # The layer stores the decision with each fact it writes, before the
        # merge knows its totals: it goes with a rationale that is already
        # true, and the document's copy gets the full one below.
        merge_dec = decision(doc, merge_did, "pin", handler, "research_merge",
                             f"Merged {len(units)} lens x market run(s) by entity + key + market; each fact is "
                             f"written to the layer with this decision before it is pinned.", [], [], timestamp=t_now)

        # A fact outside the measure list is never written to the layers: it is kept in the document as a
        # note carrying the fact, and its measure is proposed for a planner. A search for a person's question
        # pins it in the document instead (doc_pin, kept_in_document), so the answer can cite what it found
        # (features/ask-keeps-found-facts): the questions people ask are mostly off the lenses' lists.
        notes = [] if self.question_first else self.propose_unlisted(unlisted)
        # D1: write to the layers FIRST (with the decision), then pin from the row. A write the layers
        # refuse is a note too: no stage may halt a job.
        facts_append = []
        for c in merged["pins"]:
            row = self._write_or_note(c, merge_dec, "active", notes)
            if row is None:
                continue
            if row["id"] in pinned_ids or row["id"] in excluded or row["status"] == "superseded":
                continue
            ident = (row["entity"], row["key"], row["market"])
            if ident in pinned:
                continue
            facts_append.append(self._pin(row, c, merge_did, t_now))
            pinned_ids.add(row["id"])
        if self.question_first:
            for c in unlisted:
                ident = (c["entity"], c["key"], c.get("market"))
                if ident in pinned or ident in {(f["entity"], f["key"], f.get("market")) for f in facts_append}:
                    continue  # one pin per identity: what the document already holds stands
                proposed, why = self.propose(c)
                p = self.doc_pin(c, merge_did, t_now, why, proposed,
                                 reason="found for a question asked of the research; kept in this document only")
                if p["id"] not in pinned_ids and p["id"] not in excluded:
                    facts_append.append(p)
                    pinned_ids.add(p["id"])
        contests, contest_decs = [], []
        for ct in merged["contests"]:
            cid = lid("ct_", doc, ct["key"])
            cdid = uid("d_", doc, self.seed, "contest", ct["key"])
            cdec = decision(doc, cdid, "contest", handler, "open_contest",
                            f"Runs disagree on {ct['key']}: every value is kept and none is picked.",
                            [f"selection.contested[{cid}]"], [],
                            timestamp=t_now)
            vals = []
            if ct["pinned"] is not None:
                p = ct["pinned"]
                vals.append({"value": p["value"], "unit": p.get("unit"), "fact_id": p["id"], "from": "pinned",
                             "sources": list(p.get("sources", []))})
            for v in ct["values"]:
                row = self._write_or_note(v, cdec, "contested", notes)
                if row is None:
                    continue
                vals.append({"value": row["value"], "unit": row["unit"], "fact_id": row["id"],
                             "from": ", ".join(v["runs"]), "sources": list(v["sources"]),
                             "quotes": {s: q for s, q in (v.get("quotes") or {}).items() if s in v["sources"]},
                             # frozen now, so a person's pick pins it without asking the layer
                             "pin": self._pin(row, v, cdid, t_now)})
            vals = [{k: x for k, x in v.items() if x is not None} for v in vals]
            if len({repr(v["value"]) for v in vals}) < 2:
                continue
            contests.append({"id": cid, "key": ct["key"], "status": "open", "opened_by": cdid, "values": vals})
            cdec["rationale"] = (f"{len(vals)} values for {ct['key']} disagree"
                                 f"{' with the pinned value' if ct['pinned'] is not None else ''}; the layer rows are "
                                 f"contested and nothing is picked.")
            cdec["cites"] = [v["fact_id"] for v in vals] + [s for v in vals for s in v["sources"]]
            rsn.give(cdec, contest_reasoning(ct["key"], cid, vals))
            contest_decs.append(cdec)

        # an earlier year of a measure is history beside the later one: a note with the fact, never a contest
        history = list({n["id"]: n for n in (self._fact_note(c, EARLIER.format(year=c["later_as_of"][:4]))
                                             for c in merged["earlier"])}.values())
        # What a run's reasoning may cite: what the document holds once this change is applied (the contract's
        # rule, middleware-api.md section 3). A fact that passed the quote check is not always pinned (kept as
        # a note, refused by the layers, already held, or a contest that came to one value), and the source
        # of one that is not reaches the document under no pin: its note, which carries the page and the
        # quote, is cited in its place.
        held = ({x for f in existing + facts_append for x in [f.get("id"), *(f.get("sources") or [])]}
                | {x for c in (sel.get("contested") or []) + contests for v in c.get("values") or []
                   for x in [v.get("fact_id"), *(v.get("sources") or [])]}
                | {n["id"] for n in notes + history})
        # selection
        by_market, runs, run_decs, gaps = {}, [], [], []
        for u in units:
            counts = [len(c["sources"]) if not c.get("row") else len({r["domain"] for r in c["records"]})
                      for c in u["cands"] if c.get("listed", True)]
            cov = coverage_of(counts)
            by_market.setdefault(u["market"], {})[u["lens"]] = cov
            rdid = uid("d_", doc, self.seed, "run", u["lens"], u["market"])
            runs.append({"lens": u["lens"], "market": u["market"], "ran_at": t_now, "handler": handler,
                         "decision": rdid})
            gaps += u["gaps"]
            how = (f"reused {u['reused']} fact(s) from the layers" if u["reused"] else
                   f"{len(u['sources'])} source(s), {len(u['cands'])} fact(s) passed the quote check")
            run_decs.append(decision(
                doc, rdid, "edit", handler, "research_run",
                f"{u['lens']}/{u['market']}: {how}; coverage {cov}; {len(u['gaps'])} gap(s)"
                + (f"; failed: {u['error']}" if u["error"] else "") + ".",
                [f"selection.lenses_run[{u['lens']}/{u['market']}]"] + [f"selection.gaps[{g['id']}]" for g in u["gaps"]],
                [s["sid"] for s in u["sources"]], timestamp=t_now,
                fields_changed=["selection.lenses_run", "selection.coverage_by_market"]
                + (["selection.gaps"] if u["gaps"] else []),
                reasoning=run_reasoning(u, cov, self.reuse_days, doc, held, self._note_id)))
        old_cbm = sel.get("coverage_by_market") or {}
        cbm_all = {m: dict(old_cbm.get(m) or {}) for m in old_cbm}
        for m, v in by_market.items():
            cbm_all.setdefault(m, {}).update(v)
        coverage = {}
        for lens in self.lenses:
            vals = [cbm_all[m][lens] for m in cbm_all if lens in cbm_all[m]]
            if vals:
                coverage[lens] = merge_coverage(vals)
        run_keys = {(r["lens"], r["market"]) for r in runs}
        all_runs = [x for x in (sel.get("lenses_run") or []) if (x.get("lens"), x.get("market")) not in run_keys] + runs
        gaps += [n for n in notes + history if n["id"] not in {g["id"] for g in gaps}]
        camp_patch, comp_decs, found_gaps = self.competitor_patch(facts_append, t_now)
        gaps += [g for g in found_gaps if g["id"] not in {x["id"] for x in gaps}]
        gap_ids = {g["id"] for g in gaps}
        old_gaps = [g for g in (sel.get("gaps") or []) if g.get("id") not in gap_ids]
        ct_ids = {c["id"] for c in contests}
        old_ct = [c for c in (sel.get("contested") or []) if c.get("id") not in ct_ids]
        sel_patch = {"lenses_run": all_runs, "coverage": coverage, "coverage_by_market": by_market,
                     "gaps": old_gaps + gaps}
        if contests:
            sel_patch["contested"] = old_ct + contests
        skipped = sel.get("lenses_skipped") or []
        keep = [s for s in skipped if not any(s.get("lens") == l and s.get("market") in (None, m) for l, m in run_keys)]
        if len(keep) != len(skipped):
            sel_patch["lenses_skipped"] = keep  # a later run of a skipped pair removes its entry
        merge_dec["targets"] = [f"{doc}#facts[{f['id']}]" for f in facts_append] + \
            [f"{doc}#selection.coverage", f"{doc}#selection.coverage_by_market"] + \
            ([f"{doc}#selection.lenses_skipped"] if "lenses_skipped" in sel_patch else [])
        merge_dec["cites"] = list(dict.fromkeys([f["id"] for f in facts_append] +
                                                [s for f in facts_append for s in f["sources"]]))
        n_reused = sum(u["reused"] for u in units)
        merge_dec["rationale"] = (
            f"Merged {len(units)} lens x market run(s) by entity + key + market: {len(facts_append)} pin(s), "
            f"{len(contests)} contest(s), {len(gaps)} gap(s)"
            + (f", {n_reused} fact(s) reused from the layers" if n_reused else "")
            + ". Each fact was written to the layer with this decision before it was pinned; confidence is "
              "derived from source tier and corroboration.")
        if notes:
            merge_dec["targets"] += [f"{doc}#selection.gaps[{n['id']}]" for n in notes]
            merge_dec["rationale"] += (f" {len(notes)} fact(s) were kept as notes and not written to the layers "
                                       f"(not on the measure list, or refused by the layers).")
        merge_dec["fields_changed"] = ["selection.coverage", "selection.coverage_by_market"] + \
            (["selection.gaps"] if notes else [])
        if history:
            merge_dec["targets"] += [f"{doc}#selection.gaps[{n['id']}]" for n in history]
            merge_dec["rationale"] += (f" {len(history)} value(s) for an earlier year of a measure were kept as "
                                       f"notes beside the later year's.")
            if "selection.gaps" not in merge_dec["fields_changed"]:
                merge_dec["fields_changed"].append("selection.gaps")
        rsn.give(merge_dec, merge_reasoning(facts_append, contests, gaps, len(units), n_reused, notes, history))
        srcs = {s["sid"]: s for u in units for s in u["sources"]}
        self.read_sources = list(srcs.values())
        data_patch = {"selection": sel_patch, **({"campaign": camp_patch} if camp_patch else {})}
        change = {"doc": doc, "base_version": self.base, "data_patch": data_patch,
                  "read": read_of(self.data, data_patch),
                  "facts_append": facts_append, "findings_append": [],
                  "sources_append": self._source_records(facts_append, contests, srcs, cands),
                  "decisions": run_decs + [merge_dec] + contest_decs + comp_decs}
        # in the words the chat uses: no lens, pin, contest or layer (a person reads this line)
        could_not = could_not_run(units)
        result = {"summary": could_not or (
                      f"we looked into {len(units)} area(s) and kept {len(facts_append)} fact(s); sources disagree "
                      f"on {len(contests)} value(s); {len(gaps)} thing(s) are missing or set aside"
                      + (f"; {n_reused} fact(s) came from earlier research" if n_reused else "")
                      + (f"; comparators found by research: "
                         f"{', '.join(c['name'] for c in camp_patch['competitor_set']['value'])}"
                         if camp_patch else "") + "."),
                  **({"could_not_run": could_not} if could_not else {}),
                  "coverage": coverage, "reused": n_reused,
                  "sources": {sid: {"uri": s["url"], "tier": s["tier"], "licence": "open", "title": s["title"],
                                    "publisher": s["publisher"]} for sid, s in srcs.items()}}
        return result, change, self.hits

    def _source_records(self, facts_append, contests, srcs, cands) -> list[dict]:
        """The shared/sources.yaml records for every source a new pin or contest value cites:
        what it is and where to read it, so a citation in the document leads somewhere. A
        source read this run has its full record; one the layer held has what the layer row
        carried (`layer_source_record`), whatever that is: a person's confirmation is kept too."""
        from_layer = {}
        for r in [r for c in cands for r in (c.get("records") or [])] + list(self._row_recs.values()):
            rec = layer_source_record(r)
            if rec and rec["id"] not in from_layer:
                from_layer[rec["id"]] = rec
        cited = [s for f in facts_append for s in f["sources"]] + \
                [s for ct in contests for v in ct["values"] for s in v.get("sources") or []]
        out = []
        for sid in dict.fromkeys(cited):
            if not str(sid).startswith("src_"):
                continue
            s = srcs.get(sid)
            if s:
                rec = {"id": sid, "uri": s["url"], "title": s["title"], "publisher": s["publisher"],
                       "published_at": s["published_at"], "retrieved_at": s["retrieved_at"],
                       "tier": s["tier"], "domain": s["domain"], "licence": s.get("licence") or "open",
                       # the source card's origin: read by this run, or the client's own material
                       origin.KEY: origin.CLIENT if str(s.get("url") or "").startswith("material:") else origin.RESEARCH}
            elif sid in from_layer:
                rec = from_layer[sid]
            else:
                continue
            out.append({k: v for k, v in rec.items() if v not in (None, "")})
        return out

    # -- facts outside the measure list, and refused writes ---------------------
    @staticmethod
    def split_listed(units) -> tuple[list[dict], list[dict]]:
        """(the candidates on the measure list, those outside it). A row reused from the layers is listed."""
        cands = [c for u in units for c in u["cands"]]
        return [c for c in cands if c.get("listed", True)], [c for c in cands if not c.get("listed", True)]

    def propose(self, c: dict) -> tuple[bool, str]:
        """Propose the measure of a fact outside the list, for a planner: (proposed, why it is not filed).
        A proposal that fails is said in the reason; it never stops the job."""
        if self.kept_out_of_layers(c):
            return False, (c.get("unlisted_why") or UNLISTED).replace(": proposed", KEPT_OUT_PROPOSE)
        try:
            done = self.caps.layers.propose_measure(self._fact_body(c))
            reason = c.get("unlisted_why") or UNLISTED
            if not done:
                reason = reason.replace(": proposed", ": kept here for a planner (these layers take no "
                                                      "proposals)")
            return bool(done), reason
        except Exception as e:  # noqa: BLE001 - a proposal is a courtesy to the planner, never a halt
            log.warning("research: proposing %s failed: %s", c["key"], e)
            return False, (c.get("unlisted_why") or UNLISTED).replace(
                ": proposed", f": kept here; the proposal failed ({str(e)[:120]})")

    def propose_unlisted(self, unlisted: list[dict]) -> list[dict]:
        """Each fact outside the measure list, kept as a note in the document (selection.gaps' shape, the fact
        in its words), its measure proposed to the layers for a planner."""
        notes, seen = [], set()
        for c in unlisted:
            n = self._fact_note(c, self.propose(c)[1])
            if n["id"] not in seen:
                seen.add(n["id"])
                notes.append(n)
        return notes

    def doc_pin(self, c: dict, did: str, t_now: str, why: str, proposed: bool,
                reason: str = "kept in this brief only") -> dict:
        """A fact outside the measure list, kept as a pin in this document only (Brief Maker): never a layer
        row, so no origin and no version; the layer it would belong to, its sources and their quotes. Its id
        is seeded by the document and the fact, so a rerun finds the pin it already holds."""
        recs = c.get("records") or []
        lic = max((r.get("licence", "open") for r in recs), key=LICENCE_RANK.index, default="open")
        f = {"id": uid("f_", self.doc, c["entity"], c["key"], c.get("market"), repr(c["value"]), c["as_of"]),
             "entity": c["entity"], "key": c["key"], "value": c["value"], "unit": c["unit"], "as_of": c["as_of"],
             "retrieved_at": c["retrieved_at"], "sources": list(c["sources"]), "confidence": fact_confidence(recs),
             "licence": lic, "status": "active", "decision": did, "pinned_at": t_now,
             "pin_reason": reason, "layer": c["layer"], "method": c.get("method") or "report",
             "kept_in_document": {"why": why, "measure_proposed": bool(proposed)}, origin.KEY: origin.RESEARCH}
        quotes = {s: q for s, q in (c.get("quotes") or {}).items()
                  if s in f["sources"] and isinstance(q, str) and q.strip()}
        if quotes:
            f["quotes"] = quotes
        if c.get("market"):
            f["market"] = c["market"]
        return f

    def _write_or_note(self, c: dict, dec: dict, status: str, notes: list) -> dict | None:
        """`_write`, or None with the fact kept as a note when the layers refuse it, or when it may not reach them
        (a part it rests on is marked Confidential: no_layers)."""
        if self.kept_out_of_layers(c) and not self._reuses_row(c, status):
            n = self._fact_note(c, KEPT_OUT_WRITE)
            if n["id"] not in {x["id"] for x in notes}:
                notes.append(n)
            return None
        try:
            return self._write(c, dec, status=status)
        except LayersError as e:
            log.warning("research: the layers refused %s: %s", c.get("key"), e)
            n = self._fact_note(c, f"the layers refused it, so it is not filed: {str(e)[:200]}")
            if n["id"] not in {x["id"] for x in notes}:
                notes.append(n)
            return None

    def _fact_note(self, c: dict, reason: str) -> dict:
        """A fact that is not filed, in a gap's shape: what it is, its value, period, source and quote."""
        market = c.get("market") or c["run"].split("/", 1)[1]
        uris = [r.get("uri") for r in c.get("records") or [] if r.get("uri")]
        quote = next((q for q in (c.get("quotes") or {}).values() if isinstance(q, str) and q.strip()), None)
        unit = "" if c.get("unit") in (None, "text") else f" {c['unit']}"
        name = c["key"].split(".", 1)[1]
        said = (f"{reason}. The fact: {c['key']} for {c['entity']} = {c['value']}{unit}, as of {c['as_of']}"
                + (f", from {uris[0]}" if uris else "") + (f': "{quote[:300]}"' if quote else "") + ".")
        return {"id": self._note_id(c),
                "key": f"{c['entity']}:{c['key']}", "lens": c["lens"], "market": market,
                "searched": f"{name.replace('_', ' ').replace('.', ': ')} for {c['entity']} in "
                            f"{market_list([market])}",
                "sources_tried": uris or [f"research:{c['run']}"], "note": said[:900]}

    def _note_id(self, c: dict) -> str:
        """The id of the note a fact is kept as, when it is (`_fact_note`): seeded by the document and the fact."""
        return lid("gap_", self.doc, "note", c["entity"], c["key"], c.get("market"), repr(c["value"]), c["as_of"])

    def _fact_body(self, c: dict) -> dict:
        """The fact as the layers take it (Layers.append's `fact`)."""
        lic = max((r.get("licence", "open") for r in c.get("records") or []), key=LICENCE_RANK.index,
                  default="open")
        return {"layer": c["layer"], "entity": c["entity"], "key": c["key"], "market": c.get("market"),
                "value": c["value"], "unit": c["unit"], "as_of": c["as_of"], "retrieved_at": c["retrieved_at"],
                "sources": c["sources"], "quotes": c.get("quotes") or {}, "licence": lic,
                "method": c.get("method", "report")}

    @staticmethod
    def _reuses_row(c: dict, status: str) -> bool:
        """A layer row reused as it is (nothing written); not when the client's material now backs it outside
        the brand layer."""
        return bool(c.get("row") and status == "active"
                    and not (c.get("confidential") and c["row"]["layer"] != "brand"))

    def _write(self, c: dict, dec: dict, status: str) -> dict:
        if self._reuses_row(c, status):
            return c["row"]
        return self.caps.layers.append({**self._fact_body(c),
                                        **({"status": "contested"} if status == "contested" else {})}, dec)

    def _pin(self, row: dict, c: dict, did: str, t_now: str) -> dict:
        recs = row.get("source_records") or c.get("records") or []
        # what the row cites, kept for its source records: a corroborated row comes back citing
        # sources the layer held before this run, which neither the run nor the candidate read
        self._row_recs.update({r["id"]: r for r in row.get("source_records") or [] if r.get("id")})
        lic = max((r.get("licence", "open") for r in recs), key=LICENCE_RANK.index, default="open")
        f = {"id": row["id"], "entity": row["entity"], "key": row["key"], "value": row["value"], "unit": row["unit"],
             "as_of": row["as_of"], "retrieved_at": row["retrieved_at"], "sources": list(row["sources"]),
             "confidence": fact_confidence(recs), "licence": lic,
             "status": "contested" if row["status"] == "contested" else "active",
             "version": row["version"], "supersedes": row.get("supersedes"),
             "origin": origin_uri(row["layer"], row["entity"], row["key"], row["version"]), "decision": did,
             "pinned_at": t_now,
             "pin_reason": (f"research_lens {', '.join(c.get('runs') or [c['run']])}: "
                            f"{len(row['sources'])} source(s), tiers "
                            f"{'/'.join(sorted({r.get('tier', '?') for r in recs}))}"
                            + (" (reused from the layer)" if c.get("row") else "")),
             "layer": row["layer"], "method": row.get("method") or "report",
             # a row the layers already held is the layer's; one this run found and filed is research's
             origin.KEY: origin.LAYER if c.get("row") else origin.RESEARCH}
        quotes = {**_row_quotes(row), **(c.get("quotes") or {})}
        quotes = {s: q for s, q in quotes.items() if s in f["sources"] and isinstance(q, str) and q.strip()}
        if quotes:
            f["quotes"] = quotes
        if row.get("market"):
            f["market"] = row["market"]
        assert f["confidence"] in CONF
        return f


def could_not_run(units) -> str | None:
    """When every search, or every read of the pages the searches found, failed and nothing came of the run:
    the sentence that says so, in words for the person. Each failure is still a gap and the job goes on; but
    "nothing was found" is not what happened (stress test 2026-12-24: the search service returned 502 for
    every search, and the chat said only that no facts were found)."""
    failed = [u.get("failed") for u in units]
    if not units or not all(failed) or any(u["cands"] for u in units):
        return None
    n, kinds = len(units), {f[0] for f in failed}
    what = (f"none of the {n} searches went through" if kinds == {"search"} else
            f"the searches found pages, but none of the {n} sets could be read" if kinds == {"read"} else
            f"none of the {n} look-ups went through")
    why = " or ".join(dict.fromkeys(f[1] for f in failed))
    return (f"could not run: {what} ({why}). Nothing was looked up, which does not mean there is nothing to "
            f"find; try again in a little while.")


def qualifier_slug(text) -> str:
    """A qualifier as one key segment: short lowercase words joined by underscores ("Top 3" -> top_3)."""
    return re.sub(r"[^a-z0-9]+", "_", str(text or "").lower()).strip("_")[:80]


def _name_and_qualifier(key_suffix) -> tuple[str, str]:
    """(measure name, qualifier slug) from what the model wrote: `player_share.aldi` -> (player_share, aldi).
    Everything after the first dot is the qualifier (one segment)."""
    suffix = re.sub(r"[^a-z0-9_.]+", "_", str(key_suffix or "").lower()).strip("._")
    head, _, rest = suffix.partition(".")
    return head.strip("_"), qualifier_slug(rest)


def _on_the_list(lens: str, head: str, qual: str, value, unit: str) -> tuple[str, str, str, str | None]:
    """(name, qualifier, unit, why it is not listed or None). A listed measure in a unit it does not allow, or
    without the qualifier it needs, is unlisted (the layers would refuse it). Two readings are not refusals:
    a text value of a measure that takes text is in unit text (a launch written as a date is a launch), and a
    list measure (cardinality many) that takes no qualifier drops one (the item is in the value)."""
    m = None if head.startswith("x_") else BY_NAME.get((lens, head))
    if m is None:
        return head, qual, unit, UNLISTED
    if unit not in m["units"] and isinstance(value, str) and "text" in m["units"]:
        unit = "text"
    if unit not in m["units"]:
        return head, qual, unit, f"{UNLISTED} (in {unit}; {head} is measured in {', '.join(m['units'])})"
    if m["qualifier"] == "none" and qual:
        if m["cardinality"] == "many":
            return head, "", unit, None
        return head, qual, unit, f"{UNLISTED} ({head} takes no qualifier)"
    if m["qualifier"] != "none" and not qual:
        return head, qual, unit, f"{UNLISTED} ({head} needs a qualifier: the {m['qualifier']})"
    return head, qual, unit, None


def _row_quotes(row: dict) -> dict:
    """The quote each source gave for a layer row, by source id (napkin.layers/1 §4.2
    carries it on each source record)."""
    return {r["id"]: r["quote"] for r in row.get("source_records") or []
            if r.get("id") and isinstance(r.get("quote"), str) and r["quote"].strip()}


# ---------------------------------------------------------------------------
# Reasoning: every research decision is deterministic, so the code writes it
# whole from the evidence it holds. Certainty is the derived confidence.
# ---------------------------------------------------------------------------

def _where(market):
    return f" in {market_list([market])}" if market else ""


def _fact_line(f) -> str:
    unit = f" {f['unit']}" if f.get("unit") and f["unit"] not in ("text", "code", "date", "boolean") else ""
    return f"{f['entity']} {f['key']}{_where(f.get('market'))} is {f['value']}{unit}"


def run_reasoning(u, cov, reuse_days, doc, held, note_of=lambda c: None) -> dict:
    """One lens x market run: what came back, what passed the quote check,
    what was not found. Certainty from coverage: every fact corroborated
    (filled) is high, some single-source (thin) medium, nothing (empty) low.
    `held`: the pin, source and note ids the document holds after the merge. A
    point cites only those (for a fact kept as a note, `note_of` it), and the
    run's own entry when none of its ids is held."""
    lens, market = u["lens"], u["market"]
    run_addr = f"{doc}#selection.lenses_run[{lens}/{market}]"

    def in_doc(ids):
        return list(dict.fromkeys(i for i in ids if i in held)) or [run_addr]
    sids = [s["sid"] for s in u["sources"]]
    gids = [g["id"] for g in u["gaps"]]
    because, rejected = [], []
    # A focused unit (a brief's need, a person's question) searches even when
    # the layers hold fresh facts: it reuses them and searches as well.
    searched = bool(u["sources"] or u["error"] or u["queries"])
    if u["reused"]:
        rows = [c["row"]["id"] for c in u["cands"] if c.get("row")]
        because.append(rsn.point(f"The layers already held {u['reused']} fresh fact(s) for this lens and market",
                                 in_doc(rows)))
        if not searched:
            rejected.append(rsn.rej("research it again", f"the layers' facts are within the {reuse_days}-day "
                                                         f"reuse window, so a new call would spend for nothing"))
    if not searched:
        pass
    elif u["error"]:
        because.append(rsn.point(f"The research call failed: {u['error'][:160]}", gids or [run_addr]))
        rejected.append(rsn.rej("report the lens as covered", "a failed run is a gap, never a silent success"))
    else:
        # The sources a run read live in the layer; the document holds the
        # run's entry, and the sources of what it pinned or contested.
        because.append(rsn.point(f"{len(sids)} source(s) came back for {lens.replace('_', ' ')}{_where(market)}",
                                 run_addr) if sids else rsn.point("No source came back for the lens here", gids))
        passed = [c for c in u["cands"] if not c.get("row")]
        if passed:
            because.append(rsn.point(f"{len(passed)} fact(s) passed the quote check: the quote is verbatim in "
                                     f"the source and the figure is in the quote",
                                     in_doc(x for c in passed for x in [*c["sources"], note_of(c)])))
        rejected.append(rsn.rej("keep what the model read but the source does not say",
                                "a fact is kept only when its quote is in the source's excerpts"))
    if u["gaps"]:
        because.append(rsn.point(f"Not found: {', '.join(g['searched'] for g in u['gaps'][:4])}", gids))
    level = {"filled": "high", "thin": "medium"}.get(cov, "low")
    basis = {"filled": "coverage filled: every fact rests on two or more independent sources",
             "thin": "coverage thin: some facts rest on a single source",
             "empty": "coverage empty: nothing passed the checks"}[cov]
    attention = None
    if u["error"]:
        attention = "The research call failed; this lens and market is a gap until it is rerun."
    elif cov == "empty":
        attention = "Nothing was found for this lens here."
    elif cov == "thin":
        attention = "Some facts here rest on one source."
    return rsn.make(f"Ran {lens.replace('_', ' ')}{_where(market)}: coverage {cov}.", because,
                    rsn.certainty(level, basis),
                    "a new source states what was not found, or a corroborating source appears",
                    rejected=rejected, attention=attention)


def merge_reasoning(pins, contests, gaps, n_units, n_reused, notes=(), history=()) -> dict:
    """The merge: which facts were pinned and on what evidence. Certainty is
    the lowest derived confidence of the pins (source tier + independent
    corroboration), never an average and never the model's."""
    because = [rsn.point(_fact_line(f) + f": {len(f['sources'])} source(s), confidence {f['confidence']}",
                         f["id"], f["sources"]) for f in pins[:10]]
    if len(pins) > 10:
        rest = pins[10:]
        because.append(rsn.point(f"and {len(rest)} more pin(s)", [f["id"] for f in rest]))
    if not because:
        because = [rsn.point("Nothing new passed the checks to pin", [g["id"] for g in gaps])]
    rejected = [rsn.rej(f"pin one of the values for {c['key']}",
                        "the runs disagree; the contest holds every value and nothing is picked") for c in contests]
    rejected.append(rsn.rej("pin a fact the layer has not recorded",
                            "every fact is written to its layer with this decision first, then pinned from the row"))
    if notes:
        because.append(rsn.point(f"{len(notes)} fact(s) were kept as notes, not filed: they are not on the measure "
                                 f"list (proposed for a planner) or the layers refused them", [n["id"] for n in notes]))
        rejected.append(rsn.rej("file a fact under a name the measure list does not have",
                                "the layers speak only the measure list; a new measure is a planner's call"))
    if history:
        because.append(rsn.point(f"{len(history)} value(s) are for an earlier year of a measure that has a later "
                                 f"one: kept as notes, each with its date", [n["id"] for n in history]))
        rejected.append(rsn.rej("open a contest between two years of one measure",
                                "values for different years do not disagree; the latest year stands"))
    counts = {l: sum(1 for f in pins if f["confidence"] == l) for l in rsn.LEVELS}
    level = rsn.lowest(f["confidence"] for f in pins) if pins else "low"
    basis = ("lowest derived confidence of the pins (source tier + independent corroboration): "
             + ", ".join(f"{counts[l]} {l}" for l in reversed(rsn.LEVELS) if counts[l])) if pins else \
        "nothing was pinned"
    attention = [] if pins else ["Research pinned nothing; what was looked for is in the gaps."]
    if counts["low"]:
        attention.append(f"{counts['low']} pin(s) rest on thin evidence (low confidence).")
    if contests:
        attention.append(f"{len(contests)} value(s) are contested and wait for a person.")
    return rsn.make(f"Pinned {len(pins)} fact(s) from {n_units} run(s)"
                    + (f", {n_reused} reused from the layers" if n_reused else "") + ".",
                    because, rsn.certainty(level, basis),
                    "a higher-tier or corroborating source revises a value, or a person excludes a pin",
                    rejected=rejected, attention=" ".join(attention) or None)


def contest_reasoning(key, cid, vals) -> dict:
    """A contest: every value with the facts and sources it rests on;
    nothing is picked."""
    because = [rsn.point(f"The pinned value is {v['value']}" if v["from"] == "pinned"
                         else f"The {v['from']} run says {v['value']}", v["fact_id"], v.get("sources") or [])
               for v in vals]
    return rsn.make(
        f"Opened a contest on {key}; nothing is picked.", because,
        rsn.certainty("high", "the values differ as their sources state them; which is right is what is open"),
        "a primary source settles the value, or a person resolves the contest",
        rejected=[rsn.rej("pick either value silently", "nothing in the evidence says which run is right"),
                  rsn.rej("drop the contested values", "the evidence for each would be lost")],
        attention=f"The runs disagree on {key}; a person should resolve it ({cid}).")
