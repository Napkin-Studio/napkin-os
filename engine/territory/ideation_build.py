"""Builds the Ideation fixtures in app/templates/ideation/example/ (and the template's blank seed.json) from one fictional session
(Linea, a weekend return by rail in Ireland, as Territories' example; the words are the approved mock's, docs/ideation/mock/Main.dc.html),
following docs/contracts/ideation.md: the board (insights, the room's cards and the agents'), the themes, one campaign for each theme,
then Greenlight.

    cd engine && PYTHONPATH=. python -m territory.ideation_build          # rewrite the files
    cd engine && PYTHONPATH=. python -m territory.ideation_build --check  # fail if they are stale (the contract test does this)

Files (all JSON, all fictional; no real brand, person or figure):
    ../seed.json    the blank document a template instance starts from (the crew and the room, empty board)
    data.json       the finished session: 4 themes, 4 campaigns built from them and developed, 3 greenlit and sent
    facts.json      the carried research pins (Territories' example, unchanged)
    findings.json   the carried findings (Territories' example, unchanged); three are derived (status proposed)
    states/*.json   the board on the way there:
        empty       no brief linked yet: the room has put up a few cards, nothing else
        ideas       a brief linked: insights, the room's cards, the agents' starters and branches; no themes yet
        themed      the agents found the themes and filed the cards; a person moved one (held); Build the campaigns is open
        built       one campaign for each theme, built (found); develop is running
"""
from __future__ import annotations

import copy
import json
import sys

from territory import contract, example_build as tx

T0 = "2026-12-04T09:00:00Z"
BOARD_AT = "2026-12-04T09:{:02d}:00Z"
BUILD_AT, GREEN_AT, SEND_AT = "2026-12-04T10:05:00Z", "2026-12-04T11:10:00Z", "2026-12-04T11:20:00Z"
SEED = contract.IDEATION_TEMPLATE / "seed.json"


def mint(kind: str, seed: str) -> str:
    return contract.mint(kind, seed, board=True)


#: The five agents that write ideas: names and colours as engine/territory/routes.py CREW (a test holds them equal), and the room.
CREW = [
    {"id": "cr_core", "direction": "core", "role": "strategy", "name": "Close to the core", "short": "Core", "angle": 250, "colour": "#8C8577",
     "heading": "Stay on the proposition. Say it as plainly and truly as possible."},
    {"id": "cr_feel", "direction": "feel", "role": "idea", "name": "Towards a feeling", "short": "Feeling", "angle": 185, "colour": "#E07A5F",
     "heading": "Go towards the feeling the brief points at and make that feeling the whole idea."},
    {"id": "cr_opposite", "direction": "opposite", "role": "copy", "name": "The opposite pole", "short": "Opposite", "angle": 5, "colour": "#3D5AFE",
     "heading": "Go the other way from the tone the brief points at. Stay inside its mandatories."},
    {"id": "cr_adjacent", "direction": "adjacent", "role": "research", "name": "Next door", "short": "Next door", "angle": 105, "colour": "#E3A21A",
     "heading": "Look at neighbouring categories and bring back a device this category does not use."},
    {"id": "cr_outside", "direction": "outside", "role": "synthesis", "name": "Far outside", "short": "Outside", "angle": 318, "colour": "#8E5CF0",
     "heading": ("Leap out of the category entirely: take the idea from a world that has nothing to do with it, not a variation of the "
                 "category's own situation. Then come back with something the brief could use.")},
    {"id": "cr_room", "direction": "yours", "role": "strategy", "name": "The room", "short": "Room", "angle": 0,
     "heading": "What the people in the room put up. Every campaign is the room's."},
]

PEOPLE = [("aoife", "Aoife", True), ("dan", "Dan", False), ("priya", "Priya", False)]
PP = {k: mint("person", k) for k, _, _ in PEOPLE}

# The insights the Review agent finds in the brief and the research (the mock's six), as Territories' insights.
INSIGHTS = [  # id, kind, text, evidence, strength
    ("in_arrive", "truth", "Arriving tired is the worst part of the weekend.", ["f_TIRED0418"], "strong"),
    ("in_timeback", "truth", "A drive is a job somebody has to do; a train journey is time somebody gives back.", ["brief:insight", "f_ROUTE0412"], "strong"),
    ("in_journey", "tension", "Rivals sell the destination; nobody sells the journey.", ["fi_RIVALS005"], "strong"),
    ("in_driver", "tension", "One person does every drive, and quietly resents it.", ["f_DRIVER0431", "fi_NOTALK003"], "moderate"),
    ("in_friday", "truth", "Most weekends are decided on a Friday.", ["f_BOOK00447"], "moderate"),
    ("in_fare", "provocation", "What if the fare were the surprise, not the catch?", ["f_FARE00440", "fi_FARE00007"], "thin"),
]
DERIVED = {"fi_NOTALK003", "fi_FARE00007", "fi_SPONT0009"}

# The campaign themes the agents find (the mock's four). key, name, line, rests_on, named_by
THEMES = [
    ("early", "The weekend starts early", "The holiday begins at the platform, not the hotel.", ["brief:smp", "f_BOOK00447"], "person"),
    ("driver", "The driver's weekend off", "The one who always drives gets to be a passenger.", ["f_DRIVER0431", "fi_NOTALK003"], "agent"),
    ("rested", "Two hours off", "The journey is the first rest of the weekend, not the cost of it.", ["f_TIRED0418", "brief:insight"], "agent"),
    ("treat", "The journey is the treat", "The getting-there is worth wanting for itself.", ["fi_RIVALS005"], "agent"),
]
TH = {k: mint("theme", k) for k, *_ in THEMES}
#: What the redesign of "Two hours off" replaced (the theme's `was`, for undo).
WAS = {"rested": {"name": "Arrive rested", "line": "The trip gives energy back instead of taking it."}}

# The cards. key, text, kind, by (person key or agent key), theme key, extras
#   person cards: who said it; agent cards: the agent, the insight it came from, the request (push, batch, parents)
IDEAS = [
    # the room
    dict(key="r_platform", text="Platform 4 is where Saturday starts", kind="line", person="aoife", theme="early", rests_on=["brief:smp"]),
    dict(key="r_ticket", text="A ticket for the one who always drives", kind="idea", person="dan", theme="driver", suggested=["in_driver"]),
    dict(key="r_sunday", text="Sunday night with no motorway in it", kind="idea", person="aoife", theme="rested", suggested=["f_TIRED0418"]),
    dict(key="r_kids", text="Kids pick the carriage, not the route", kind="idea", person="dan", theme="treat"),
    dict(key="r_sulk", text="The car stays home and sulks", kind="idea", person="priya", theme="driver", rests_on=["f_DRIVER0431"]),
    dict(key="r_1840", text="Sunday, the 18:40 home", kind="reference", person="priya", theme="rested"),
    dict(key="r_fare", text="Do we have to show the fare at all?", kind="question", person="priya", theme=None),
    # the agents' starters, once the insights landed
    dict(key="a_breakfast", text="Breakfast served the minute you sit down", agent="core", frm="in_timeback", rests_on=["brief:smp"], theme="early", push="seed"),
    dict(key="a_whim", text="Leave on a Friday whim, back by Sunday tea", agent="core", frm="in_friday", rests_on=["f_BOOK00447"], theme="early", push="seed"),
    dict(key="a_facing", text="Facing seats: the first real chat all week", agent="feel", frm="in_driver", rests_on=["fi_NOTALK003"], theme="driver", push="seed"),
    dict(key="a_shoes", text="Shoes off before the first stop", agent="feel", frm="in_arrive", rests_on=["f_TIRED0418"], theme="rested", push="seed"),
    dict(key="a_bliss", text="Nothing happens on this train. Bliss.", agent="opposite", frm="in_timeback", rests_on=["f_ROUTE0412"], theme="rested", push="seed"),
    dict(key="a_playlist", text="A playlist for every line west", agent="adjacent", frm="in_journey", rests_on=["fi_RIVALS005"], theme="treat", push="seed"),
    dict(key="a_queue", text="A theme-park queue where the queue is the ride", agent="outside", frm="in_journey", rests_on=["fi_RIVALS005"], theme="treat",
         push="seed"),
    # branches: Same way from Dan's card, a Challenge, a combination, and a person building on an agent's card
    dict(key="p_keys", text="The keys stay on the hook all weekend", agent="core", parents=["r_ticket"], push="same", batch="same_ticket", theme="driver"),
    dict(key="p_name", text="A ticket with the driver's name on it", agent="core", parents=["r_ticket"], push="same", batch="same_ticket", theme="driver"),
    dict(key="p_rival", text="Maybe the driver likes driving: give them the window seat, not a day off", agent="review", parents=["r_ticket"], push="rival",
         batch="rival_ticket", theme="driver", state="aside"),
    dict(key="c_driver", text="The driver gets the ticket and the car gets the weekend off", agent="core", parents=["r_ticket", "r_sulk"], push="combine",
         batch="combine_driver", instruction="Put these two together, and keep it kind to drivers.", theme="driver", rests_on=["f_DRIVER0431"]),
    dict(key="b_1752", text="Friday 17:52 is a destination", kind="line", person="aoife", parents=["a_whim"], theme="early"),
]
ID = {i["key"]: mint("idea", i["key"]) for i in IDEAS}
SEEDS = {"seed_" + a: mint("batch", "seed_" + a) for a in ("core", "feel", "opposite", "adjacent", "outside")}
BATCH = {k: mint("batch", k) for k in ("same_ticket", "rival_ticket", "combine_driver")} | SEEDS
#: A person dragged "The car stays home and sulks" into The driver's weekend off: held, no agent moves it.
HELD = "r_sulk"

# One campaign for each theme: Territories' example routes, built by the room from the theme (origin board), re-ranked among the four.
CAMPAIGNS = [("early", "started", 1), ("driver", "passenger", 2), ("rested", "sunday", 3), ("treat", "mixtape", 4)]
EVIDENCE = {"mixtape": ["fi_RIVALS005", "f_BOOK00447"]}   # Territories' cites a find this board has not made


def _person(key: str, name: str, you: bool) -> dict:
    return {"name": name, **({"you": True} if you else {})}


def _idea(n: int, spec: dict, *, themed: bool = True) -> dict:
    d = {"text": spec["text"], "kind": spec.get("kind", "idea")}
    if "person" in spec:
        d.update(by="person", who=PP[spec["person"]])
    else:
        d.update(by="agent", agent=spec["agent"])
    if spec.get("frm"):
        d["from"] = spec["frm"]
    if spec.get("parents"):
        d["parents"] = [ID[p] for p in spec["parents"]]
    if spec.get("push"):
        d["push"] = spec["push"]
        d["batch"] = BATCH[spec.get("batch") or "seed_" + spec["agent"]]
    if spec.get("instruction"):
        d["instruction"] = spec["instruction"]
    if spec.get("rests_on"):
        d["rests_on"] = list(spec["rests_on"])
    if spec.get("suggested"):
        d["suggested"] = list(spec["suggested"])
    if themed:
        d["theme"] = TH[spec["theme"]] if spec.get("theme") else None
        if spec["key"] == HELD:
            d["placed"] = True
    d["state"] = spec.get("state", "live")
    d["at"] = BOARD_AT.format(5 + n)
    return d


def _theme(order: int, key: str, name: str, line: str, rests_on: list, named_by: str) -> dict:
    t = {"name": name, "line": line, "rests_on": rests_on, "named_by": named_by, "order": order}
    if key in WAS:
        t["was"] = dict(WAS[key])
    return t


def _campaign(theme: str, key: str, rank: int) -> dict:
    r = copy.deepcopy(next(x for x in tx.ROUTES if x["key"] == key))
    r["rank"] = rank
    if key in EVIDENCE:
        r["ev"] = EVIDENCE[key]
    t = tx._territory(r)
    t["crew"] = "cr_room"
    t["origin"] = {"kind": "board", "theme": TH[theme]}
    t["theme"] = next(name for k, name, *_ in THEMES if k == theme)[:40]
    return t


def _stages(now: str) -> list[dict]:
    names = (("board", "Board"), ("campaigns", "Campaigns"), ("develop", "Develop"), ("greenlight", "Greenlight"), ("send", "Send"))
    order = [s for s, _ in names]
    i = order.index(now) if now in order else len(order)
    return [{"id": s, "name": n, "status": "done" if k < i else ("now" if k == i else "next")} for k, (s, n) in enumerate(names)]


def seed() -> dict:
    """The blank document: the crew and the room, nothing on the board, no approvals."""
    return {"schema_version": 1, "title": "Ideation", "focus": {"sources": [], "insights": []}, "crew": copy.deepcopy(CREW), "territories": [],
            "greenlit": [], "run": {"state": "draft", "approvals": {}, "decisions": []}, "board": {"ideas": {}, "themes": {}, "people": {}}}


def final() -> dict:
    """The finished session: themes, one campaign each, developed, three greenlit and sent to Deck Studio."""
    terr = [_campaign(*c) for c in CAMPAIGNS]
    green = [("t_started", [], "verified"), ("t_sunday", [], "verified"), ("t_passenger", ["fi_NOTALK003"], "sent_flagged")]
    chosen = [g[0] for g in green]
    held = ID[HELD]
    return {
        "schema_version": 1, "title": "Linea: Weekend by Rail",
        "upstream": {tx.BRIEF_ID: tx.BRIEF, tx.RESEARCH_ID: {"campaign": {"name": "Linea: Weekend by Rail"}}},
        "focus": {"sources": [{"id": f"brief:{k}", "in_play": True} for k in ("smp", "insight", "audience", "desired_response", "mandatories", "tone_world_assets")]
                  + [{"id": f[0], "in_play": True} for f in tx.FACTS] + [{"id": f[0], "in_play": f[0] != "fi_FARE00007"} for f in tx.FINDINGS],
                  "insights": [dict(id=i, kind=k, text=t, evidence=e, strength=s, by="engine", rank=n + 1, **({"derived": True} if set(e) & DERIVED else {}))
                               for n, (i, k, t, e, s) in enumerate(INSIGHTS)]},
        "crew": copy.deepcopy(CREW),
        "territories": terr,
        "greenlit": [{"territory_id": i, "by": "Aoife", "at": GREEN_AT, "rests_on_derived": d, "derived_resolution": r} for i, d, r in green],
        "asks": [{"id": "ask_passenger", "kind": "derived_evidence", "territory_id": "t_passenger", "ids": ["fi_NOTALK003"], "status": "answered",
                  "answer": "send_flagged", "by": "Aoife", "at": GREEN_AT,
                  "text": "Passenger Seat rests on a finding the agent derived and nobody has verified. Verify it, or send it flagged?"}],
        "notes": [{"id": "nt_themes", "agent": "review", "at": BOARD_AT.format(40), "text": "Found 4 themes in 19 cards. One card a person placed stays where they put it."},
                  {"id": "nt_built", "agent": "strategy", "at": BUILD_AT, "text": "Built one campaign for each of the 4 themes."}],
        "sends": [{"id": "snd_deck", "to": "deck-maker", "territory_ids": chosen, "not_chosen": [t["id"] for t in terr if t["id"] not in chosen],
                   "by": "Aoife", "at": SEND_AT, "status": "sent"}],
        "review": {"sensitive": {"required": False, "status": "not_needed"}},
        "run": {"state": "done", "stage": "send", "gate": None, "stages": [dict(s, status="done") for s in _stages("send")],
                "approvals": {"campaigns": {"by": "Aoife", "at": BUILD_AT, "decision": "approve"}, "greenlight": {"by": "Aoife", "at": GREEN_AT, "decision": "approve"}},
                "decisions": [{"gate": "campaigns", "kind": "approve", "by": "Aoife", "at": BUILD_AT}, {"gate": "greenlight", "kind": "approve", "by": "Aoife", "at": GREEN_AT}],
                "calls": {"model": 24, "lookups": 0},
                "done": {"summary": "4 campaigns, one for each theme; 3 greenlit and sent to Deck Studio.", "routes": 4, "greenlit": 3, "sent": 3}},
        "board": {
            "ideas": {ID[s["key"]]: _idea(n, s) for n, s in enumerate(IDEAS)},
            "themes": {TH[k]: _theme(n, k, name, line, ro, nb) for n, (k, name, line, ro, nb) in enumerate(THEMES)},
            "people": {PP[k]: _person(k, name, you) for k, name, you in PEOPLE},
            "look": {"cards": {held: {"x": 612, "y": 248}, ID["r_platform"]: {"x": 244, "y": 58}}, "zoom": 1, "show": "all", "arrange": "themes",
                     "speaker": PP["aoife"]},
            "undo": [{"label": "Moved “The car stays home and sulks” to The driver's weekend off",
                      "writes": [{"path": f"board.ideas.{held}.theme", "before": TH["treat"]}, {"path": f"board.ideas.{held}.placed", "before": None}]},
                     {"label": "Renamed the theme to “The weekend starts early”",
                      "writes": [{"path": f"board.themes.{TH['early']}.name", "before": "Friday is already the weekend"},
                                 {"path": f"board.themes.{TH['early']}.named_by", "before": "agent"}]}]},
    }


def _board_only(d: dict) -> dict:
    """Before any campaign: no routes, nothing greenlit, asked or sent."""
    d = copy.deepcopy(d)
    d.update({"territories": [], "greenlit": [], "asks": [], "sends": [], "notes": [n for n in d["notes"] if n["id"] == "nt_themes"]})
    d.pop("review", None)
    return d


def states(d: dict) -> dict[str, dict]:
    out = {}
    # empty: no brief linked; the room has put up a few cards (no sources to rest on, no theme)
    e = seed()
    e["title"] = "Weekend by rail"
    room = [s for s in IDEAS if s["key"] in ("r_platform", "r_ticket", "r_sunday", "r_kids")]
    ideas = {}
    for n, s in enumerate(room):
        card = _idea(n, s, themed=False)
        card.pop("rests_on", None)
        card.pop("suggested", None)
        ideas[ID[s["key"]]] = card
    e["board"] = {"ideas": ideas, "themes": {}, "people": {PP[k]: _person(k, name, you) for k, name, you in PEOPLE},
                  "look": {"zoom": 1, "show": "all", "arrange": "cards", "speaker": PP["dan"]}}
    e["run"].update({"stage": "board", "stages": _stages("board")})
    out["empty"] = e
    # ideas: a brief linked; insights, the room's cards and the agents' (starters and branches); no themes yet
    i = _board_only(d)
    i["notes"] = []
    i["board"]["themes"] = {}
    i["board"]["ideas"] = {ID[s["key"]]: _idea(n, s, themed=False) for n, s in enumerate(IDEAS)}
    i["board"]["look"] = {"zoom": 1, "show": "all", "arrange": "cards", "speaker": PP["aoife"]}
    i["board"]["undo"] = []
    i["run"] = {"state": "draft", "stage": "board", "gate": None, "stages": _stages("board"), "approvals": {}, "decisions": [],
                "calls": {"model": 9, "lookups": 0}}
    out["ideas"] = i
    # themed: the agents found the themes and filed every card; a person moved one (held) and renamed a theme. Build the campaigns is open.
    t = _board_only(d)
    t["run"] = {"state": "gate", "stage": "board", "stages": _stages("board"), "approvals": {}, "decisions": [],
                "gate": {"id": "campaigns", "n": 1, "of": 2, "agent": "review", "dex": "Build one campaign for each theme.", "checks": [], "blocked_by": []},
                "agent": {"key": "review", "activity": "human"}, "calls": {"model": 11, "lookups": 0}}
    out["themed"] = t
    # built: one campaign for each theme, still thoughts; develop (worlds, checks, the blind judge) is running
    b = copy.deepcopy(d)
    b["territories"] = [tx._found_only(c) for c in b["territories"]]
    for c in b["territories"]:
        c.pop("rank", None)
    b.update({"greenlit": [], "asks": [], "sends": []})
    b.pop("review", None)
    b["run"] = {"state": "building", "stage": "develop", "gate": None, "stages": _stages("develop"),
                "approvals": {"campaigns": d["run"]["approvals"]["campaigns"]}, "decisions": d["run"]["decisions"][:1],
                "agent": {"key": "strategy", "activity": "work", "step_index": 1, "step_total": 4}, "calls": {"model": 16, "lookups": 0}}
    out["built"] = b
    return out


def build() -> dict[str, dict]:
    d = final()
    files = {"data": d, "facts": tx.facts(), "findings": tx.findings()}
    files.update({f"states/{k}": v for k, v in states(d).items()})
    for f in files.values():
        # The board's look is a top-level appearance member (board_look), so dragging a card rolls into one entry.
        if isinstance(f, dict) and isinstance(f.get("board"), dict) and "look" in f["board"]:
            f["board_look"] = f["board"].pop("look")
    return files


def _text(obj: dict) -> str:
    return json.dumps(obj, indent=1, ensure_ascii=False) + "\n"


def main() -> int:
    files = {contract.IDEATION_EXAMPLE_DIR / f"{name}.json": obj for name, obj in build().items()}
    files[SEED] = seed()
    stale = []
    for p, obj in files.items():
        text = _text(obj)
        if "--check" in sys.argv:
            if not p.exists() or p.read_text() != text:
                stale.append(str(p.relative_to(contract.IDEATION_TEMPLATE)))
        else:
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_text(text)
    if stale:
        print("stale fixtures:", ", ".join(stale), "(run python -m territory.ideation_build)")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
