"""The person's hand at gates 2 and 3 (deck-gate-edits), the way gate 1's beat editor works (deck-beat-editor, storyline_edit).

Owner (Sai, for Shrey, 2026-11-29): "Extend Shrey's editor". Every gate edits the same way, with the actions of Sai's #264 (deck-handoffs):

* **edit** — the page writes the person's words as a run key, made against the sha256 of the stage file it edits (``base``), and the
  engine applies it on that gate's approval, before the next stage, with no model call (as ``storyline_edit`` does for stage b):

  - ``territories_edit`` ``{base, territories: [{id, name, thought, why, own?}], by, at}`` rewrites c_territories.json: each route's
    words (the fields that changed are listed in its ``person_words``), and a route of the person's own (``own: true``, id
    ``t_own_<n>``) joins the routes with ``origin: human``. The pick stays the approval's (``approvals.territories.picked``).
  - ``idea_edit`` ``{base, line, idea, by, at}`` rewrites d_idea.json's ``campaign_line`` and ``idea``.

  An edit made against another file is refused in words (StaleEdit), never guessed onto it; one already applied is recognised by its
  ``person.edit_sha``.

* **retry** and **own idea** need the model, so they are asks: gate requests ``{id, gate, kind: retry|own, by, at, note?, own?}`` the
  middleware forwards once the app wrote them. ``act`` handles each once, at the gate the run holds, and records it in the ledger
  ``<stages>/gate_requests.json``:

  - a retry removes that stage's file and everything after it and queues the person's note for that stage's next call (live only: a
    replay cannot write a stage again, and says so);
  - an own idea (gate 3) pins the person's line and sentence: stage d is written again around them (the note asks for it) and
    ``reapply_pins`` puts them back over whatever the model wrote. Live only: a replay refuses it in words, as it refuses a retry
    (owner, 2026-11-29), and changes nothing.

No model is called here. The fixtures in the tests are invented.
"""
from __future__ import annotations

import copy
import json
import re
from pathlib import Path

from . import storyline_edit as _se
from .storyline_edit import EditRefused, StaleEdit, clean_title, sha_bytes, who

__all__ = ["EditRefused", "StaleEdit", "check_territories", "apply_territories", "check_idea", "apply_idea", "check_request", "act",
           "take_notes", "reapply_pins", "view"]

#: The longest words a route's part or the idea's part may be (a paragraph at most, as #264 allowed).
TEXT_MAX = 600
#: The longest note a retry carries.
NOTE_MAX = 1000
#: The most routes of the person's own one gate 2 takes.
OWN_ROUTES_MAX = 3
TERRITORY_FIELDS = ("name", "thought", "why")
LEDGER = "gate_requests.json"
GATE_STAGE = {"storyline": "b", "territories": "c", "idea": "d"}
STAGE_FILE = {"b": "b_storyline.json", "c": "c_territories.json", "d": "d_idea.json"}
#: What a stage's run also wrote beside its file (removed with it, so it is written again with it).
COMPANIONS = {"b": ("insight_judge.json", "b_storyline.agents.json"), "c": ("c_territories.agents.json",), "d": ("d_idea.agents.json",)}
#: The files after stage d (the server's ``final`` step).
FINAL = ("fit.json", "e_copy.json", "red_team.json", "e_repair_1.json", "e_repair_2.json", "repair_record.json")
ORDER = ("b", "c", "d")
KINDS = ("retry", "own", "edit")
_OWN_ID = re.compile(r"t_own_[1-9]\d?")
_ID = re.compile(r"[A-Za-z0-9_-]{1,40}")


def _words(v, what: str) -> str:
    t = clean_title(v)
    if len(t) > TEXT_MAX:
        raise EditRefused(f"{what} is longer than {TEXT_MAX} characters")
    return t


def _base(edit: dict, what: str) -> str:
    base = str(edit.get("base") or "")
    if not re.fullmatch(r"[0-9a-f]{64}", base):
        raise EditRefused(f"the {what} edit names no file it was made against (base must be the sha256 of the stage file)")
    return base


def _fingerprint(e: dict) -> str:
    return sha_bytes(json.dumps({k: v for k, v in e.items() if k not in ("by", "at")}, sort_keys=True, ensure_ascii=False).encode())


# ------------------------------------------------------------------------------------------------ gate 2: the territories

def check_territories(edit) -> dict:
    """``{base, territories: [{id, name, thought, why, own}], by, at}``, checked for shape. Raises EditRefused."""
    if not isinstance(edit, dict):
        raise EditRefused("the territories edit must be an object {base, territories, by, at}")
    base = _base(edit, "territories")
    rows = edit.get("territories")
    if not isinstance(rows, list) or not rows:
        raise EditRefused("the territories edit needs the routes")
    out, seen, own = [], set(), 0
    for i, x in enumerate(rows, 1):
        if not isinstance(x, dict):
            raise EditRefused(f"route {i} is not an object")
        tid = str(x.get("id") or "")
        mine = x.get("own") is True
        if not _ID.fullmatch(tid) or (mine and not _OWN_ID.fullmatch(tid)):
            raise EditRefused(f"route {i} names no route the territories can have")
        if tid in seen:
            raise EditRefused(f"route {i} repeats the route '{tid}'")
        seen.add(tid)
        row = {"id": tid, "own": mine, **{f: _words(x.get(f), f"route {i}'s {f}") for f in TERRITORY_FIELDS}}
        if not row["name"] or (mine and not row["thought"]):
            raise EditRefused(f"route {i} needs a name" + (" and a thought" if mine else ""))
        own += mine
        out.append(row)
    if own > OWN_ROUTES_MAX:
        raise EditRefused(f"bring at most {OWN_ROUTES_MAX} routes of your own")
    return {"base": base, "territories": out, "by": str(edit.get("by") or "")[:120], "at": str(edit.get("at") or "")[:40]}


def territories_sha(edit: dict) -> str:
    e = check_territories(edit)
    return _fingerprint(e)


def apply_territories(c: dict, edit: dict, current_sha: str) -> dict:
    """Stage c with the person's routes in it (a new dict; ``c`` is not changed). Raises StaleEdit when the edit was made against
    another file, EditRefused when it leaves out a route the agents wrote or names one stage c does not have."""
    e = check_territories(edit)
    if e["base"] != current_sha:
        raise StaleEdit("the territories changed since you edited them: your edit is kept on the page; check it against the new routes and approve again")
    have = [t for t in c.get("territories") or [] if isinstance(t, dict) and t.get("id")]
    ids = [str(t["id"]) for t in have]
    given = {x["id"]: x for x in e["territories"]}
    unknown = [x["id"] for x in e["territories"] if not x["own"] and x["id"] not in ids]
    if unknown:
        raise EditRefused("your routes name routes these territories do not have (" + ", ".join(unknown) + "): reload the page and edit again")
    missing = [i for i in ids if i not in given and not any(t.get("id") == i and t.get("origin") == "human" for t in have)]
    if missing:
        raise EditRefused("a route the agents wrote cannot be taken out (" + ", ".join(missing) + "): pick another route instead")
    new = copy.deepcopy(c)
    changed, added = {}, []
    for t in new.get("territories") or []:
        if not isinstance(t, dict) or t.get("id") not in given:
            continue
        x = given[t["id"]]
        fields = [f for f in TERRITORY_FIELDS if x[f] != clean_title(t.get(f))]
        for f in fields:
            t[f] = x[f]
        if fields:
            t["person_words"] = sorted(set(t.get("person_words") or []) | set(fields))
            changed[t["id"]] = fields
    for x in e["territories"]:
        if x["own"] and x["id"] not in ids:
            new.setdefault("territories", []).append({"id": x["id"], "name": x["name"], "thought": x["thought"],
                                                      "why": x["why"] or "Brought by the agency's own team.", "sketch": "",   # no sketch: the person wrote a thought, not a scene
                                                      "origin": "human", "by": who(e["by"])})
            added.append(x["id"])
    new["person"] = {"base": e["base"], "edit_sha": territories_sha(edit), "by": e["by"], "at": e["at"], "changed": changed, "added": added}
    return new


# ------------------------------------------------------------------------------------------------ gate 3: the idea

def check_idea(edit) -> dict:
    """``{base, line, idea, by, at}``, checked for shape. Raises EditRefused."""
    if not isinstance(edit, dict):
        raise EditRefused("the idea edit must be an object {base, line, idea, by, at}")
    base = _base(edit, "idea")
    line, idea = _words(edit.get("line"), "the idea line"), _words(edit.get("idea"), "the idea in a sentence")
    if not line:
        raise EditRefused("the idea line has no words")
    return {"base": base, "line": line, "idea": idea, "by": str(edit.get("by") or "")[:120], "at": str(edit.get("at") or "")[:40]}


def idea_sha(edit: dict) -> str:
    return _fingerprint(check_idea(edit))


def applied(stage_obj: dict | None, edit_sha: str) -> bool:
    """True when this very edit is already in the stage file (its ``person.edit_sha``)."""
    p = (stage_obj or {}).get("person") if isinstance(stage_obj, dict) else None
    return bool(isinstance(p, dict) and p.get("edit_sha") == edit_sha)


def apply_idea(d: dict, edit: dict, current_sha: str) -> dict:
    """Stage d with the person's line and sentence (a new dict). Raises StaleEdit when made against another file."""
    e = check_idea(edit)
    if e["base"] != current_sha:
        raise StaleEdit("the idea changed since you edited it: your edit is kept on the page; check it against the new idea and approve again")
    new = copy.deepcopy(d)
    fields = []
    old_line = str(d.get("campaign_line") or "").strip()
    if e["line"] != clean_title(old_line):
        if old_line:   # the line is the line: where the work says the agents' line word for word, it says the person's
            new = _swap(new, old_line, e["line"])
        new["campaign_line"] = e["line"]
        fields.append("line")
    if e["idea"] and e["idea"] != clean_title(d.get("idea")):
        new["idea"] = e["idea"]
        fields.append("idea")
    new["person"] = {"base": e["base"], "edit_sha": idea_sha(edit), "by": e["by"], "at": e["at"], "fields": fields,
                     **({"line": new["campaign_line"]} if "line" in fields else {})}
    return new


def _swap(node, old: str, line: str):
    """``node`` with ``old`` (and ``old`` without its closing stop) written as ``line`` in every string but refs and ids. A copy."""
    if isinstance(node, str):
        out = node.replace(old, line)
        bare = old.rstrip(".!?")
        return out.replace(bare, line.rstrip(".!?")) if bare and bare != old else out
    if isinstance(node, list):
        return [_swap(x, old, line) for x in node]
    if isinstance(node, dict):
        return {k: (v if k in ("refs", "id", "ref") else _swap(v, old, line)) for k, v in node.items()}
    return node


# ------------------------------------------------------------------------------------------------ retry and own idea: the asks

def check_request(r) -> dict:
    """One gate request, checked and trimmed to what the engine reads; raises EditRefused for one it will not take."""
    if not isinstance(r, dict):
        raise EditRefused("a gate request must be an object")
    rid = str(r.get("id") or "")
    if not re.fullmatch(r"[A-Za-z0-9_.:-]{1,80}", rid):
        raise EditRefused("a gate request needs an id (letters, digits, dots, dashes, colons; at most 80)")
    gate, kind = r.get("gate"), r.get("kind")
    if gate not in GATE_STAGE:
        raise EditRefused(f"gate request {rid}: the gate must be one of {', '.join(GATE_STAGE)}")
    if kind not in KINDS:
        raise EditRefused(f"gate request {rid}: the kind must be retry, own or edit (words go in through the gate's editor)")
    out = {"id": rid, "gate": gate, "kind": kind, "by": str(r.get("by") or "a person")[:120], "at": str(r.get("at") or "")[:40]}
    if r.get("note") is not None:
        if not isinstance(r["note"], str) or len(r["note"]) > NOTE_MAX:
            raise EditRefused(f"gate request {rid}: the note must be text of at most {NOTE_MAX} characters")
        if r["note"].strip():
            out["note"] = r["note"].strip()
    if kind == "own":
        own = r.get("own")
        if gate != "idea" or not isinstance(own, dict):
            raise EditRefused(f"gate request {rid}: your own idea goes in at the idea gate (own: {{line, idea}}); your own route is added in the territories editor")
        got = {k: clean_title(own.get(k)) for k in ("line", "idea")}
        if not all(got.values()):
            raise EditRefused(f"gate request {rid}: your own idea needs line and idea")
        if any(len(v) > TEXT_MAX for v in got.values()):
            raise EditRefused(f"gate request {rid}: keep each part under {TEXT_MAX} characters")
        out["own"] = got
    if kind == "edit":   # G1 UAT: 'Ask the agents to rewrite around my edits' at gate 1: the person's beats, the storyline written around them
        if gate != "storyline":
            raise EditRefused(f"gate request {rid}: a rewrite around your edits is asked at the storyline; at the other gates your words go in as they are")
        beats = r.get("beats")
        if not isinstance(beats, list) or not beats or len(beats) > _se.BEATS_MAX:
            raise EditRefused(f"gate request {rid}: the rewrite needs your beats (1 to {_se.BEATS_MAX})")
        got = []
        for b in beats:
            key = b.get("key") if isinstance(b, dict) else None
            title = clean_title(b.get("title")) if isinstance(b, dict) else ""
            if not title or len(title) > _se.TITLE_MAX or (key is not None and not (isinstance(key, str) and re.fullmatch(r"[a-z][a-z0-9_]{0,40}", key))):
                raise EditRefused(f"gate request {rid}: each beat needs words (at most {_se.TITLE_MAX} characters)")
            got.append({"key": key, "title": title, "words": "yours" if key is None or b.get("words") == "yours" else "agents"})
        out["beats"] = got
        prop = clean_title(r.get("proposition")) if isinstance(r.get("proposition"), str) else ""
        if prop:
            out["proposition"] = prop[:_se.TITLE_MAX]
    return out


def read_ledger(stages: Path) -> dict:
    try:
        v = json.loads((Path(stages) / LEDGER).read_text())
    except (OSError, ValueError):
        v = {}
    v = v if isinstance(v, dict) else {}
    return {"requests": dict(v.get("requests") or {}), "notes": dict(v.get("notes") or {}), "pins": dict(v.get("pins") or {})}


def write_ledger(stages: Path, ledger: dict) -> None:
    Path(stages).mkdir(parents=True, exist_ok=True)
    (Path(stages) / LEDGER).write_text(json.dumps(ledger, indent=1, ensure_ascii=False))


def downstream(stage: str) -> list:
    """Every file written after ``stage``: the later stages' files (and their companions) and the final step's."""
    out = []
    for s in ORDER[ORDER.index(stage) + 1:]:
        out += [STAGE_FILE[s], *COMPANIONS[s]]
    return out + list(FINAL)


def _drop(stages: Path, names) -> list:
    gone = []
    for n in names:
        p = Path(stages) / n
        if p.exists():
            p.unlink()
            gone.append(n)
    return gone


#: The gates in the run's order (an agency deck's; a deck type may hold fewer).
GATE_ORDER = ("storyline", "territories", "idea")


def act(stages: Path, requests: list, held: str | None, live: bool, order: tuple | list | None = None, current: str | None = "") -> dict:
    """Act on the gate requests not handled yet, in order, at the gate the run holds (``held``). Returns ``{handled: [ids], dropped:
    [files], notices: [..]}``. Where a request stands is read from the run's own gate position, never from which stage files exist:
    ``order`` is the gates this run holds, ``current`` the gate the run is at (held, or the next one its stages are being written for;
    None once every gate is passed; left out, it is ``held``).

    - a request for ``held`` is acted on;
    - one for a gate the run has not reached yet (later in ``order``, or ``current`` while its stage is still being written) waits,
      unrecorded, even when an older stage file for it is on disk (Codex review: approvals in flight must not refuse it);
    - one for a gate the run has passed is refused in words (an approval made before a rewrite must never pass it), as is one for a
      gate this deck does not hold.
    Each handled request is in the ledger with its status and message."""
    order = tuple(order or GATE_ORDER)
    current = held if current == "" else current
    stages = Path(stages)
    ledger = read_ledger(stages)
    out = {"handled": [], "dropped": [], "notices": []}
    for raw in requests or []:
        try:
            r = check_request(raw)
        except EditRefused as e:
            rid = str(raw.get("id") or "") if isinstance(raw, dict) else ""
            if rid and rid not in ledger["requests"]:
                ledger["requests"][rid] = {"status": "refused", "message": str(e)}
                out["handled"].append(rid)
            continue
        if r["id"] in ledger["requests"]:
            continue
        stage = GATE_STAGE[r["gate"]]
        here, now_at = (order.index(r["gate"]) if r["gate"] in order else -1), (order.index(current) if current in order else len(order))
        if here >= 0 and (here > now_at or (here == now_at and r["gate"] != held)):
            continue   # the run has not reached this gate yet: it waits
        if not (stages / STAGE_FILE[stage]).exists():
            continue   # its stage is not written yet: it waits
        rec = {"gate": r["gate"], "kind": r["kind"], "by": r["by"], "at": r["at"]}
        try:
            if here < 0:
                raise EditRefused(f"this deck has no {r['gate']} gate, so this was not done")
            if r["gate"] != held:
                raise EditRefused(f"the run is past the {r['gate']} gate, so this was not done: ask again at the gate that is open")
            msg = _act(stages, ledger, r, stage, live, out)
            ledger["requests"][r["id"]] = {**rec, "status": "done", "message": msg}
        except EditRefused as e:
            ledger["requests"][r["id"]] = {**rec, "status": "refused", "message": str(e)}
            out["notices"].append(str(e))
        out["handled"].append(r["id"])
    write_ledger(stages, ledger)
    return out


def _act(stages: Path, ledger: dict, r: dict, stage: str, live: bool, out: dict) -> str:
    if r["kind"] == "retry":
        if not live:
            raise EditRefused("a replay cannot write a stage again: asking the Deck agent to try again needs a live run")
        out["dropped"] += _drop(stages, [STAGE_FILE[stage], *COMPANIONS[stage], *downstream(stage)])
        ledger["notes"][stage] = retry_note(r["gate"], r.get("note") or "")
        return "the step is written again once, with your note" if r.get("note") else "the step is written again once"
    if r["kind"] == "edit":   # G1 UAT: stage b written again around the person's beats; reapply_pins puts their words back over it
        if not live:
            raise EditRefused("a replay cannot write the storyline again: rewriting it around your edits needs a live run. Approve to use your edits as they are")
        try:
            before = json.loads((stages / STAGE_FILE["b"]).read_text())
        except (OSError, ValueError):
            before = {}
        named = {b["key"] for b in r["beats"] if b["key"]}
        ledger["pins"]["b"] = {"beats": r["beats"], **({"proposition": r["proposition"]} if r.get("proposition") else {}),
                               "taken_out": [k for k in _se.section_keys(before) if k not in named], "by": r["by"], "at": r["at"], "request": r["id"]}
        out["dropped"] += _drop(stages, [STAGE_FILE[stage], *COMPANIONS[stage], *downstream(stage)])
        ledger["notes"][stage] = rewrite_note(r["beats"], r.get("proposition") or "", r.get("note") or "")
        return "the storyline is written again around your edits, your words kept"
    # an own idea at gate 3. Owner (Sai, 2026-11-29): a replay cannot write the work around it, so it changes nothing (as a retry)
    if not live:
        raise EditRefused("a replay cannot write the work around your idea: building the work around your idea needs a live run")
    own = r["own"]
    ledger["pins"]["d"] = {"campaign_line": own["line"], "idea": own["idea"], "by": who(r["by"]), "at": r["at"], "request": r["id"]}
    out["dropped"] += _drop(stages, [STAGE_FILE[stage], *COMPANIONS[stage], *downstream(stage)])
    ledger["notes"][stage] = own_idea_note(own, r.get("note") or "")
    return "your idea is pinned; the work is written again around it"


def retry_note(gate: str, note: str) -> str:
    """What a retried stage reads after its own prompt: the person asked again, with their note when they wrote one."""
    return (f"\n\n<person_note gate=\"{gate}\">\n{note}\n</person_note>\nA person at the agency asked for this step again with the note "
            "above. Follow it wherever it does not break a rule above.") if note else \
        "\n\nA person at the agency asked for this step again. Write it afresh."


def rewrite_note(beats: list, proposition: str = "", note: str = "") -> str:
    """The person's storyline, as stage b reads it when they asked the agents to rewrite around their edits."""
    rows = "\n".join(f"{n}. [{'yours' if b['words'] == 'yours' else 'agents'}] {b['title']}" for n, b in enumerate(beats, 1))
    return ("\n\n<persons_storyline>\n" + rows + (f"\nProposition [yours]: {proposition}" if proposition else "") + "\n</persons_storyline>\n"
            "A person at the agency edited the storyline above. Write the storyline again around it: one section per beat, in this order; a "
            "beat marked yours is that section's title word for word; write the evidence, the claims and the other parts so they support "
            "the person's beats, citing only what the inputs give; write no section for a beat the person took out."
            + (f"\n<person_note>{note}</person_note>" if note else ""))


def own_idea_note(own: dict, note: str = "") -> str:
    """The person's own idea, as stage d reads it: build on it, keep the line and the sentence exactly."""
    return ("\n\n<persons_own_idea>\n" + f"Line: {own['line']}\nIdea: {own['idea']}" + "\n</persons_own_idea>\nA person at the agency wrote "
            "this idea. Build the executions, channel roles and everything else on it. Keep the campaign line and the idea sentence exactly "
            "as written." + (f"\n<person_note>{note}</person_note>" if note else ""))


def take_notes(stages: Path) -> dict:
    """The queued notes ({stage: text}), each read once: they are cleared from the ledger as they are taken."""
    ledger = read_ledger(stages)
    notes = dict(ledger["notes"])
    if notes:
        ledger["notes"] = {}
        write_ledger(stages, ledger)
    return notes


def reapply_pins(stages: Path) -> list:
    """Put a pinned own idea back over stage d (after the model wrote it again): the person's line and sentence always win, and
    stage d records them as the person's (``person.line``). Returns the fields put back. A storyline rewritten around the person's
    edits (gate 1) gets their beats back the same way (reapply_storyline)."""
    ledger = read_ledger(stages)
    reapply_storyline(stages, ledger)
    pin = ledger["pins"].get("d")
    p = Path(stages) / STAGE_FILE["d"]
    if not pin or not p.exists():
        return []
    try:
        d = json.loads(p.read_text())
    except (OSError, ValueError):
        return []
    back = [k for k in ("campaign_line", "idea") if pin.get(k) and d.get(k) != pin[k]]
    person = d.get("person") if isinstance(d.get("person"), dict) else {}
    if back or person.get("line") != pin["campaign_line"]:
        for k in back:
            d[k] = pin[k]
        d["person"] = {**person, "line": pin["campaign_line"], "own_idea": True, "by": pin.get("by"), "at": pin.get("at")}
        p.write_text(json.dumps(d, indent=1, ensure_ascii=False))
    return back


def reapply_storyline(stages: Path, ledger: dict | None = None) -> bool:
    """G1 UAT (2026-12-11): once stage b is written again around the person's beats, their storyline is applied to it as a beat edit is
    (storyline_edit.apply, no model call): their words for each beat marked yours, their order, their own beats, and the beats they took
    out stay out; the rewritten sections stand for the rest. Once per rewrite. True when it was applied."""
    ledger = ledger or read_ledger(stages)
    pin = ledger["pins"].get("b")
    p = Path(stages) / STAGE_FILE["b"]
    if not pin or pin.get("applied") or not p.exists():
        return False
    raw = p.read_bytes()
    try:
        b = json.loads(raw)
    except ValueError:
        return False
    keys = _se.section_keys(b)
    beats = [{"key": x["key"] if x["key"] in keys else None,
              "title": x["title"] if x["words"] == "yours" or x["key"] not in keys else clean_title(b[x["key"]].get("title"))}
             for x in pin["beats"] if x["words"] == "yours" or x["key"] in keys]
    named = {x["key"] for x in beats if x["key"]}
    beats += [{"key": k, "title": clean_title(b[k].get("title"))} for k in keys if k not in named and k not in (pin.get("taken_out") or [])]
    edit = {"base": sha_bytes(raw), "beats": beats, "by": pin.get("by") or "", "at": pin.get("at") or "",
            **({"proposition": pin["proposition"]} if pin.get("proposition") else {})}
    try:
        new = _se.apply(b, edit, sha_bytes(raw))
    except EditRefused:
        return False
    keep = Path(stages) / "b_storyline.agents.json"
    if not keep.exists():
        keep.write_bytes(raw)
    p.write_text(json.dumps(new, indent=1, ensure_ascii=False))
    ledger["pins"]["b"] = {**pin, "applied": True}
    write_ledger(stages, ledger)
    return True


def view(stages: Path) -> dict:
    """``run.human``: each handled request's status and message, for the screens ({} when there is none)."""
    reqs = {k: {kk: vv for kk, vv in v.items() if kk in ("status", "message", "gate", "kind")} for k, v in read_ledger(stages)["requests"].items()}
    return {"requests": reqs} if reqs else {}
