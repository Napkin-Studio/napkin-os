"""Skye, who scripts (features/script-editor.clan): the relay's `write` op.

One job per action a person presses in the Script editor (Tighten, Make it 10 s, Add a beat,
Write the VO, Say it another way, a draft from one line, Cut him). In: the target's lines, the
neighbouring rows (at most 4,000 characters), the references with their roles and, for the ones the
words name, their front pictures (relay-api WriteInput). Out: drafts that land as suggestions
(relay-api Write), or a question when she cannot go on without the person (needs_input): a real
choice or a fact only they know. Nothing is sent to an image or video provider and no Runway money
is spent: it is an internal op on the text quota.

What Skye sees (features/claude-layer.clan, item 7): each named reference's card (cards.py: what its
picture shows, so she writes the cast and the places as they look), on a draft or a Tell Skye ask the
first four characters' pictures themselves (pictures.py, 512 px), the person's linked notes
(input.text), the brand's rules, imagery and linked documents (input.context, cut to the write budget
by job_context.py), the brief (brief.py) and the length rule for a length she must land on
(`write.lengthRule`, model payload only).

One call per press (item 16): no look-and-fix loop. A draft that still runs long keeps its words and
its note says so; quoted speech written into a shot's action is taken out at once (a spoken line is a
beat); a question with one option reaches the person, who answers it with one press. What stays is
transport: the model port's schema-repair retry (the JSON's shape, not its content) and one try of up
to WRITE_S on the port (cutdowns.plan_port), inside the relay Lambda's room.

`ModelWriter` asks Claude through the director's model port with the director's own per-click model
(config.json's director.perClickModel, else director/claude.py PER_CLICK: an inference-profile id on
Bedrock, which the local model backend reads too), so the relay needs no new setting and Skye never
sends an id of her own (UAT 2026-11-18: a bare "claude-sonnet-5-5" went verbatim to Bedrock, a 400). `PassthroughWriter` answers
deterministically with no model: the local relay, and the tests' fake-model contract.

The relay, not the model, owns these: each draft's target and base_hash are the input's (echoed back,
so a draft lands after a reload and a stale one is caught on Keep), a draft for any other target is
dropped, new beats keep inside the shot, and the length and speech notes.
"""

from __future__ import annotations

import re
import time
from pathlib import Path
from typing import Callable

from contracts import Contracts

PROMPT_VERSION = "skye.v10"  # skye.v7 to v9 stay bundled: ModelWriter(prompt_version="skye.v9") rolls back (v7: a shorter version keeps the spoken lines, UAT round 3 R3-F7; v8: a shot's own beats stay, no speech in its action, its length kept, and input.write.redo, UAT round 5 R5-F1; v9: the cast's cards and pictures, the notes, the brand, the length rule up front, one call per press, features/claude-layer.clan; v10: the notes linked to the script come as Linked note context items, no longer in input.text, features/pt-context-budgets.clan)
PURPOSE = "writer"
PROMPTS = Path(__file__).parent / "prompts"
ASK_HOOK = "[ask]"
SENTENCE = re.compile(r"(?<=[.!?])\s+")
MENTION = re.compile(r"(?<![\w@])@([a-z][a-z0-9]{1,23}(?:_[a-z0-9][a-z0-9-]{0,31})?)")
# One try of up to WRITE_S inside the relay Lambda's ROOM_S (cutdowns.plan_port), as the cut plan and the size plan:
# Opus at medium thinks, and its thinking counts against MAX_TOKENS (features/claude-layer.clan, item 15).
WRITE_S = 45.0
ROOM_S = 52.0
MAX_TOKENS = 10000
EFFORT = "medium"     # absent config.director.efforts.write (owner 2026-12-06: medium for every step)
# The cast Skye looks at on a draft or a Tell Skye ask: the first CAST_PICTURES character refs with a picture.
CAST_PICTURES = 4
CAST_PX = 512
PICTURE_INTENTS = ("draft", "instruct")


def output_schema(contracts_root: Path) -> dict:
    """What the model must answer: drafts, or a question. Self-contained (the port takes one schema)."""
    from director.director import _inline, load_schemas

    schemas = load_schemas(contracts_root)
    write = _inline({"$ref": "relay-api.schema.json#/$defs/Write"}, schemas, "relay-api.schema.json")
    question = _inline({"$ref": "common.schema.json#/$defs/question"}, schemas, "common.schema.json")
    return {
        "type": "object",
        "properties": {
            "writes": {"type": "array", "maxItems": 16, "items": write},
            "question": question,
            "rationale": {"type": "string", "maxLength": 2000},
        },
        "additionalProperties": False,
    }


def keep_names(before: str, lines: list[dict]) -> list[dict]:
    """A draft keeps the person's @names (owner 2026-10-15: the script turned '@samurai' into
    @samurai_front, @samurai_side… shot by shot). Where the words say a bare @samurai, a view of it the
    words never name (@samurai_back) goes back to @samurai."""
    said = set(MENTION.findall(before))
    bare = {n for n in said if "_" not in n}

    def back(m: re.Match) -> str:
        name = m.group(1)
        key = name.split("_", 1)[0]
        return "@" + (key if "_" in name and key in bare and name not in said else name)
    return [{**x, "text": MENTION.sub(back, x["text"])} for x in lines]


def mode_of(w: dict) -> str:
    """How the write runs: explicit, else draft for the draft intent and revise for the rest."""
    return w.get("mode") or ("draft" if w.get("intent") == "draft" else "revise")


# An ask about a shot's length (UAT round 5, R5-F1: "Make Maya funnier" on a 1 s shot came back at 4 s).
LENGTH_ASK = re.compile(r"\b(?:\d+(?:\.\d+)?\s*(?:s|secs?|seconds?)\b|shorter|longer|length|quicker|faster|slower|"
                        r"tighter|tighten|trim|time|seconds?|linger|hold)", re.IGNORECASE)
# The intents whose draft keeps the shot's length unless the ask is about it.
KEEPS_LENGTH = ("instruct", "rephrase")


def keeps_length(w: dict) -> bool:
    """A shot draft that keeps the shot's planned length: a free ask or a rephrase not about length."""
    return (w["target"].get("kind") == "shot" and w.get("intent") in KEEPS_LENGTH
            and not LENGTH_ASK.search(w.get("instruction") or ""))


def settle(inp: dict, out: dict) -> dict:
    """The relay's part of the answer: target, base_hash and mode from the input (echoed, so a draft
    lands the right way after a reload), other targets dropped, the person's @names kept (keep_names),
    new beats inside the shot, notes cut to 200 characters, and a shot's length kept unless the ask is
    about it (keeps_length; R5-F1)."""
    w = inp["write"]
    before = " ".join(x["text"] for x in w["lines"])
    target = w["target"]
    mode = mode_of(w)
    writes = []
    for d in out.get("writes") or []:
        if d.get("target", target) != target:
            continue
        d = {**d, "target": target, "base_hash": w["base_hash"], "mode": mode, "note": (d.get("note") or "")[:200]}
        if keeps_length(w):
            d.pop("duration_s", None)
        if d.get("lines"):
            d["lines"] = keep_names(before, d["lines"])
        if d.get("new_beats"):
            d["new_beats"] = [{**b, "text": keep_names(before, [{"text": b["text"]}])[0]["text"]} for b in d["new_beats"]]
        limit = d.get("duration_s") or w.get("seconds")
        if d.get("new_beats") and limit:
            d["new_beats"] = [{**b, "at_s": min(b["at_s"], int(limit * 2) / 2)} for b in d["new_beats"]]
        writes.append(d)
    return {"writes": writes, **({"question": out["question"]} if out.get("question") and not writes else {}),
            "rationale": out.get("rationale", "")}


SLUG = re.compile(r"^(?:INT|EXT|EST|INT\.?/EXT|I/E)[. ]", re.IGNORECASE)


def rough_seconds(lines: list[dict]) -> float:
    """A page's rough length by the one rule the Script editor's band uses (web script/compose.ts
    roughSeconds, skye.v6 rule 10): an action line is one beat, max(2, words / 6) s; a dialogue line
    2.5 words a second; a slugline, a cue, a parenthetical and a transition take no time."""
    s = 0.0
    for x in lines:
        kind, text = x.get("type") or x.get("kind") or "action", (x.get("text") or "").strip()
        if not text or kind in ("character", "parenthetical", "transition", "centered", "direction"):
            continue
        words = len(text.split())
        if kind == "dialogue":
            s += words / 2.5
        elif not SLUG.match(text):
            s += max(2.0, words / 6)
    return round(s, 1)


def page_goal(w: dict) -> float | None:
    """The length a page (a scene) must land on: `seconds` for Make it N s, the script's target for a draft; None
    for any other ask or target."""
    if w["target"].get("kind") != "scene":
        return None
    goal = w.get("seconds") if w.get("intent") == "fit_seconds" else (w.get("context") or {}).get("target_s") if w.get("intent") == "draft" else None
    return float(goal) if goal else None


def length_rule(w: dict) -> dict | None:
    """The band's rule (rough_seconds) as numbers, stated up front for a page that must land on a length (skye.v9
    rule 10; features/claude-layer.clan, item 16): the length, the action words that fill it on their own (one beat of
    at most 12 words is 2 s) and the spoken words that fill it on their own (2.5 a second). Mixed, the seconds add up.
    None when the ask has no length to land on."""
    goal = page_goal(w)
    if not goal:
        return None
    return {"target_s": goal, "action_words_max": int(goal // 2) * 12, "dialogue_words_max": int(goal * 2.5)}


def too_long(w: dict, res: dict) -> dict | None:
    """A page draft (a scene) that runs well past its length (live test 2026-11-18: a 15 s film drafted
    at about 60 s, "Make it 15 s" at 53 s): how long it ran and what it was for; None when it fits."""
    goal = page_goal(w)
    if not goal or not res.get("writes"):
        return None
    about = rough_seconds(res["writes"][0].get("lines") or [])
    return {"about_s": about, "target_s": goal} if about > goal + max(3.0, goal * 0.2) else None


def long_note(over: dict) -> str:
    """What the draft's note says when it still runs long: plainly, with the presses that fit it."""
    return (f"This runs about {over['about_s']:g} s for {over['target_s']:g} s. Tighten or Make it "
            f"{over['target_s']:g} s will fit it.")


# Words in quotes for someone to say ("Easy now. Nobody wakes up."), in straight or curly quotes.
QUOTED = re.compile(r"[\"\u201c\u201d]([^\"\u201c\u201d]{2,}?)[\"\u201c\u201d]")
# An ask that asks for words to be said: then a quoted line in the action is what was asked.
ASKS_FOR_WORDS = re.compile(r"\b(?:line|lines|say|says|said|saying|speak|speaks|speech|dialogue|talk|talks|words?|quote|"
                            r"shout|shouts|yell|yells|tell|tells|voice|vo|v\.o\.)\b", re.IGNORECASE)
SPEECH_NOTE = "Took the quoted line out of the action: a spoken line is a beat."


def added_speech(w: dict, res: dict) -> str | None:
    """A shot draft that puts a spoken line into the action the ask never asked for (UAT round 5, R5-F1: "Make Maya
    funnier" on shot 5, whose "Good boy." is a beat, came back with '...whispers like a hostage negotiator: "Easy now.
    Nobody wakes up."', so the shot would say two lines). The first new quote, or None."""
    if w["target"].get("kind") != "shot" or not res.get("writes") or ASKS_FOR_WORDS.search(w.get("instruction") or ""):
        return None
    if w.get("intent") in ("draft", "write_vo", "cut_name"):
        return None
    said = {q.strip().lower() for x in w["lines"] for q in QUOTED.findall(x.get("text") or "")}
    for x in res["writes"][0].get("lines") or []:
        if x.get("type") not in ("action", "direction"):
            continue
        for q in QUOTED.findall(x.get("text") or ""):
            if q.strip().lower() not in said:
                return q.strip()[:200]
    return None


def without_speech(lines: list[dict], before: list[dict]) -> list[dict]:
    """A shot's action with the quoted speech it was not asked for taken out, the sentence closed again (the shot's
    line stays its beat). Run at once, never by asking again (features/claude-layer.clan, item 16)."""
    said = {q.strip().lower() for x in before for q in QUOTED.findall(x.get("text") or "")}

    def strip(text: str) -> str:
        out = re.sub(r"\s*[:,\u2014-]?\s*[\"\u201c\u201d]([^\"\u201c\u201d]{2,}?)[\"\u201c\u201d]",
                     lambda m: m.group(0) if m.group(1).strip().lower() in said else "", text)
        out = re.sub(r"\s+([.,!?])", r"\1", out).strip()
        return out if not out or out[-1] in ".!?" else out + "."
    return [{**x, "text": strip(x["text"])} if x.get("type") in ("action", "direction") else x for x in lines]


def empty_nudge(question: dict | None) -> bool:
    """A question that offers no choice (owner 2026-10-15: "Draft the scene as written?" with one option,
    "Draft it", on an empty script): a nudge with exactly one option. skye.v9 rule 6 says never to ask one; if one
    still comes it reaches the person, whose one press answers it (no second call). The eval scores it as a miss."""
    if not question or question.get("kind") != "nudge":
        return False
    return len([o for o in question.get("options") or [] if "value" in o]) == 1


def with_note(draft: dict, extra: str) -> dict:
    """The draft with `extra` after its own note, within the note's 200 characters (the relay's words kept whole)."""
    own = (draft.get("note") or "").strip()
    room = 200 - len(extra) - 1
    if own and room > 0:
        own = own if len(own) <= room else own[:max(0, room - 1)].rstrip() + "…"
        return {**draft, "note": f"{own} {extra}"[:200]}
    return {**draft, "note": extra[:200]}


def _no_asset(refs: list[dict]) -> list[dict]:
    """The refs as Claude reads them: name, role, label and card; never a picture's url or hash."""
    return [{k: v for k, v in r.items() if k != "asset"} for r in refs]


class ModelWriter:
    prompt_version = PROMPT_VERSION

    def __init__(self, port, contracts_root: Path, prompt_dir: Path = PROMPTS, prompt_version: str = PROMPT_VERSION,
                 model: Callable[[], str] | None = None):
        """`model`: the id to ask, read at each write (make() passes the director's per-click model). None: the
        port's own route for the writer purpose (the eval, the tests)."""
        self.port = port
        self._model = model
        self.prompt_version = prompt_version
        self.system = (prompt_dir / f"{prompt_version}.md").read_text()
        self.schema = output_schema(contracts_root)

    @property
    def model(self) -> str:
        """The id this writer asks, for the job's agent block."""
        if self._model:
            return self._model()
        port_model = getattr(self.port, "model", None)
        return port_model if isinstance(port_model, str) else "unknown"

    def payload(self, req: dict, fetch=None, cards=None) -> tuple[dict, list[dict], dict]:
        """What Skye reads for one press, the pictures attached, and what the relay did to get them: the brief and the
        context cut to the write budgets, each named ref's card, on a draft or a Tell Skye ask the first four
        characters' pictures, and the length rule. No picture's url or hash reaches the model."""
        import brief as briefs
        import job_context
        import pictures

        # A linked brief, cut to the write op's budget (features/brief-node.clan); the brand's rules, imagery and the
        # linked documents cut to the write budget (job_context); none: the input as it came.
        inp = job_context.for_op("write", briefs.for_op("write", req["input"]))
        w = inp["write"]
        ctx = w.get("context") or {}
        refs = list(ctx.get("refs") or [])
        seen: dict = {"cards": 0, "pictures": 0}
        if cards is not None and any((r.get("asset") or {}).get("url") for r in refs):
            try:
                refs = cards.attach(refs, req.get("jobId", "")).refs
                seen["cards"] = sum(1 for r in refs if r.get("card"))
            except Exception:
                pass  # a card never fails a write: she goes on from the names
        images: list[dict] = []
        shown: list[dict] = []
        if fetch is not None and w.get("intent") in PICTURE_INTENTS:
            cast = [{"asset": r["asset"], "role": "character", "label": r["name"]}
                    for r in refs if r.get("role") == "character" and (r.get("asset") or {}).get("url")]
            shown = pictures.labelled(cast, fetch, CAST_PICTURES, CAST_PX, images)
            seen["pictures"] = len(shown)
        write = {**w, "context": {**ctx, "refs": _no_asset(refs)}} if "refs" in ctx else dict(w)
        rule = length_rule(w)
        if rule:
            write["lengthRule"] = rule
        payload = {**inp, "write": write}
        if shown:
            payload["pictures"] = shown
        return payload, images, seen

    def write(self, req: dict, *, fetch=None, cards=None, effort: str | None = None) -> dict:
        """One press, one call (features/claude-layer.clan, item 16). `fetch` reads the relay's own store only;
        `cards` is the relay's Cards (None with Claude off or no model); `effort` is config.director.efforts.write."""
        from cutdowns import plan_port
        from director.model import Usage

        import brief as briefs

        started = time.monotonic()
        inp = briefs.for_op("write", req["input"])
        payload, images, seen = self.payload(req, fetch, cards)
        usage = Usage()
        t0 = time.monotonic()
        model = self._model() if self._model else None
        port = plan_port(self.port, ROOM_S - (t0 - started))
        try:
            answer = port.call(PURPOSE, self.system, {"op": "write", "input": payload}, self.schema, usage=usage,
                               attribution=req.get("jobId", "write"), model=model, max_tokens=MAX_TOKENS,
                               effort=effort or EFFORT, images=images or None, vision=bool(images))
        except Exception as e:
            # What Skye spent before it failed is still Claude's cost on this job (as the cut plan's, F21).
            e.usage = {"input_tokens": getattr(usage, "input_tokens", 0), "output_tokens": getattr(usage, "output_tokens", 0)}
            raise
        res = settle(inp, answer)
        said = []
        over = too_long(inp["write"], res)
        if over:
            # Still long: her words stand, and the note says so with the presses that fit it (no second call).
            res["writes"][0] = with_note(res["writes"][0], long_note(over))
            said.append(f"relay: the draft runs about {over['about_s']:g} s for {over['target_s']:g} s; the note says so.")
        if added_speech(inp["write"], res):
            # A spoken line written into a shot's action (R5-F1): taken out at once; the shot's line stays its beat.
            res["writes"][0] = with_note({**res["writes"][0], "lines": without_speech(res["writes"][0]["lines"], inp["write"]["lines"])},
                                         SPEECH_NOTE)
            said.append("relay: took the quoted speech out of the shot's action.")
        if seen["cards"] or seen["pictures"]:
            said.append(f"relay: Skye saw {seen['cards']} card{'s' if seen['cards'] != 1 else ''}"
                        f"{' and ' + str(seen['pictures']) + ' picture' + ('s' if seen['pictures'] != 1 else '') if seen['pictures'] else ''}.")
        if said:
            res["rationale"] = f"{' '.join(said)} {res.get('rationale', '')}".strip()[:2000]
        res["_latencyMs"] = round((time.monotonic() - t0) * 1000)
        res["_usage"] = {"input_tokens": getattr(usage, "input_tokens", 0), "output_tokens": getattr(usage, "output_tokens", 0)}
        return res


def _first_sentence(text: str) -> str:
    parts = SENTENCE.split(text.strip(), maxsplit=1)
    return parts[0] if parts else text


WHERE = re.compile(r"\b(?:at|in|inside)\s+(?:the\s+)?([a-z][a-z'-]+)", re.IGNORECASE)


def _draft_script(instruction: str | None) -> list[dict]:
    """A short screenplay from a brief: a slugline, the premise as action, a close. Mirrors the web
    mock (mockWrite.draftScript); the real model writes a proper draft (prompts/skye.v9.md)."""
    brief = (instruction or "").strip()
    where = WHERE.findall(brief)
    slug = f"INT. {(where[-1] if where else 'location').upper()} - DAY"
    premise = (brief[:1].upper() + brief[1:]).rstrip(". ") + "." if brief else "An idea in a line."
    return [{"type": "action", "text": slug},
            {"type": "action", "text": premise},
            {"type": "action", "text": "We stay on the effort, then cut to the end card."}]


class PassthroughWriter:
    """No model: a plain, predictable draft for each intent (the local relay; the tests)."""

    model = "passthrough"
    prompt_version = PROMPT_VERSION

    def write(self, req: dict, **_) -> dict:
        inp = req["input"]
        w = inp["write"]
        lines = [dict(x) for x in w["lines"]]
        words = " ".join(x["text"] for x in lines)
        # The brief a draft writes from (the hook may be planted there, as a draft carries no item words).
        brief = (w.get("instruction") or "").strip()
        if ASK_HOOK in f"{words} {brief}" and not inp.get("answer"):
            return {"writes": [], "question": {
                "id": "q_00000000000000000000000000", "kind": "block", "text": "Who is this scene about?",
                "why": "There is not enough here to draft from.",
                "options": [{"id": "maya", "label": "Maya", "value": {"route": "draft"}},
                            {"id": "someone", "label": "Someone new", "value": {"route": "draft"}}],
                "allow_text": True}, "rationale": "passthrough: asked (the [ask] hook)"}
        intent = w["intent"]
        note = {"tighten": "I tightened it.", "fit_seconds": f"I tightened it to fit {w.get('seconds', 0):g} s.",
                "rephrase": "I said it another way.", "add_beat": "I added a beat.", "write_vo": "I wrote the VO.",
                "draft": "I drafted it from your line.", "cut_name": f"I cut @{w.get('name', '')}.",
                "instruct": "I did what you asked."}[intent]
        draft: dict = {"target": w["target"], "base_hash": w["base_hash"], "note": note}
        if intent in ("tighten", "fit_seconds"):
            draft["lines"] = [{**x, "text": _first_sentence(x["text"])} if x["type"] == "action" else x for x in lines]
            if intent == "fit_seconds" and w.get("seconds"):
                draft["duration_s"] = round(min(30.0, max(0.5, float(w["seconds"]))), 1)
        elif intent == "rephrase":
            draft["lines"] = [{**x, "text": " ".join(reversed(SENTENCE.split(x["text"].strip())))} if x["type"] == "action" else x for x in lines]
        elif intent == "instruct":
            # A free 'Tell Skye' ask: the model follows the instruction. The passthrough cannot, so it
            # returns the words unchanged (the instruction is carried for the model; mode is echoed).
            draft["lines"] = lines
        elif intent == "cut_name":
            name = w.get("name", "")
            draft["lines"] = [{**x, "text": re.sub(rf"\s*@{re.escape(name)}(?![a-z0-9_-])", "", x["text"]).strip()} for x in lines]
        elif intent == "draft":
            # A draft writes a short screenplay from the instruction (the brief), never the item's words,
            # so the prompt is never diffed as the writer's own prose (owner's named bug, 2026-11-03).
            # The real model writes a proper draft (prompts/skye.v9.md); this stub keeps the shape.
            draft["lines"] = _draft_script(inp["write"].get("instruction"))
        else:
            draft["lines"] = lines
            kind = "vo" if intent == "write_vo" else "moment"
            text = f"VO: {_first_sentence(words)}" if kind == "vo" else "A beat to breathe."
            draft["new_beats"] = [{"kind": kind, "at_s": 0.0 if kind == "vo" else 0.5, "text": text[:500]}]
        return settle(inp, {"writes": [draft], "rationale": f"passthrough: {intent}"})


def make(director) -> PassthroughWriter | ModelWriter:
    """Skye on the director's model port with the director's per-click model (as cards.py does), or the
    passthrough when the relay has no model."""
    inner = getattr(director, "director", director)   # ClaudeDirector wraps the harness lane's Director
    port = getattr(inner, "port", None)
    if port is None:
        return PassthroughWriter()
    from contracts_dir import contracts_dir

    return ModelWriter(port, contracts_dir(), model=lambda: inner.per_click_model)


def check(contracts: Contracts, out: dict) -> list[str]:
    """Each draft against relay-api Write."""
    errs: list[str] = []
    for d in out.get("writes") or []:
        errs += contracts.errors("relay-api.schema.json#/$defs/Write", d)
    return errs

