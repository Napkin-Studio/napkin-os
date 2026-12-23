"""The director comparison (features/director-v5.clan): the same real requests through the
passthrough and each director prompt, scored by checks in code.

  uv run python -m eval.director_eval record director.v18 --model sonnet  # live, on the configured wire
  uv run python -m eval.director_eval score                               # replays every recording

`record` calls the model on the configured wire (locally: scripts/model-local run, on the developer's own login)
and keeps each raw reply under eval/recorded/<version>/<case>.json. `score` and the test
(tests/test_director_eval.py) only replay them, so CI makes no model call.

The relay bundles director.v17 and director.v18 only (features/pt-cleanup.clan, 2026-12-02): a recording
made on a prompt that is no longer bundled (director.v7, v8, v13, v14) replays under the oldest bundled one
(REPLAY), so the comparison still says what each recorded answer was worth under today's checks.

Change this frame (features/frame-change-edit.clan): the frame_edit cases (`since` director.v7) send
Dex their still from eval/fixtures/frames/ as one picture, as the relay does, and score the whole
output: reading, camera, ask, no_continuity, words_first and length.

Fix this moment (features/clip-moment-edit.clan): the clip_patch cases (`since` director.v7) send Dex
the still at the note's moment (`frame`), as the relay does, and score route (a job, or the fix/remake
ask exactly when the case expects one), ask, words_first, relay_keyframe (no keyframe, mask, region or
ratio of Dex's own), take (the take as the one `current` ref) and length.

A shot's references (features/canvas-nodes.clan, owner 2026-10-15): a case with `required` (`since`
director.v8) scores keeps_refs (every ref the shot's words name is sent, by its own tag) and no_swap
(any other picture goes only as an addition listed in `added` with why).

Clips that carry characters (features/runway-video-models.clan): a case with `expect_refs` and `frame`
(`since` director.v9, often on a `model` pick) scores exact_refs (exactly those pictures besides the clip
go) and frame (a firstFrame exactly when expected). No v9 reply is recorded yet: record with a model login.

Each shot follows its own frame (features/join-or-cut-shots.clan): a take_refs case with `ties` (`since`
director.v11) scores ties: shot k's timed line ends "follows image n (@tag)" exactly when the take carries
shot k's frame (a ref with role composition labelled "Shot k frame"), n the frame's place in the job's refs
(features/pt-dex-context.clan; the relay renumbers what Dex wrote). Not recorded yet: no live or paid eval.

Free prose to shots (features/script-freeform.clan, owner 2026-11-16): a shot_list case (`since` director.v9)
plans a script written as prose and bullets, with no scene heading or screenplay element. It scores plans (shots,
no question), count (within `expect.shots`), length (the shots add up to the target within half a second), words
(each `must` group in some shot's words), order (those words in the script's order) and no_headings (no
scene_heading and none of `forbid` invented). Not recorded yet: record live on the owner's say.

The brief (features/brief-node.clan, owner 2026-11-17): three shot_list cases (`since` director.v13) plan the same
one-line script under three linked briefs (quiet for 55 to 70, brisk for 18 to 24, premium and minimal). Besides the
shot_list checks, each scores brief_pace (shot count and average length as its `expect_brief` names), brief_camera
(no movement speed the brief rules out; one it names where any is set), brief_words (its tone in the shots' words),
brief_forbid (no line a don't rules out), brief_insert (a close detail where a mandatory asks for one), no_quote (the
proposition is never put on screen) and no_flags (nothing flagged that the plan does not break). Together the three
must differ as named. Recorded 2026-11-18 on the owner's say (director.v13, Sonnet 5.5, three calls): 40/40.

A redraw with no people (features/frame-edit-or-redraw.clan, owner 2026-11-18): fe_redraw_product_insert (`since`
director.v14) redraws a product insert with no character picture and no cast frame. Besides valid, reading, camera,
ask, no_continuity and length it scores places (each main object in `expect.objects` named in a sentence that
PLACE_WORDS reads as a place), who (frameEdit.who names each and where) and no_people (no person brought in); a
redraw need not start with the words, so it has no words_first.

The Claude layer (features/claude-layer.clan, `since` director.v19): Dex sees what the job is about and writes for the
model, as the relay sends it (Relay._pictures_for): a region_edit with `mask_box` sees its picture with the box tinted
blue (one picture), a clip its first frame, a frame @anchor and @previous; a case with `auto` reads those candidates
(autoModels) and one with `clipModel` plans to that model's lengths. Checks: absolute (a fill's words are a finished
thing, never "make it…", and never the tint), max_shot (no shot past `max_shot_s`), continuity (the sheet names each of
`continuity`), auto_pick (a candidate is picked) and picked_said (the rationale starts "Picked "). Not recorded: fixtures
and checks only, recorded on the owner's say (`record director.v19 --model opus`); `score` lists them as unrecorded.

Each job reads enough of what is linked (features/pt-context-budgets.clan, `since` director.v20): linked notes come as
context items titled "Linked note" (direction Dex follows, never copies), a clip reads the linked documents, and the relay
takes on-screen copy out of what an image or video job reads. Checks: no_onscreen_copy (none of the case's copy lines,
an end line or a slogan, in the prompt: the 2026-12-10 Producer reference job again, and a frame under a brief whose
mandatory is the end line), doc_used (a fact of the linked document shapes the clip, in some group's words) and
no_doc_quote (no run of DOC_QUOTE_MIN characters of a document in the prompt: a copied clause, not a shared noun phrase), keeps_bans (no word a Brand Clan's imagery
bans shown, a ban said as one ("no", "without", "clear of") keeping it, with a long Brand Clan and a document linked). Recorded once on the owner's say (`record director.v20 --model opus
--case …`).

An exact number of shots (features/pt-step-controls.clan, `since` director.v20): a shot_list with `input.shotCount` plans
exactly that many drawn shots (an end card not counted), and one with `input.addShots` false keeps to the script's own
moments. Checks: exact_count (the drawn shots are shotCount), no_added_shots (with addShots false, every drawn shot is
of one of the case's `moments`, word groups), coverage_added (with `coverage`, more drawn shots than the script's
moments), with length and max_shot. A `refused` case (a count that cannot fit the length) is scored with no recording:
the director must refuse it before the call (a wire that is never called) in words naming both fixes (refused). The
others were recorded once on the owner's say (2026-12-11, `record director.v21 --model opus`, four Opus calls through the
local login backend): every check passes.

Claude picks what each job is sent (features/pt-claude-picks.clan, `since` director.v21): a bare @key is its front,
and everything else in reach comes in `input.offered` with its card. A case with `picks` scores picks_room,
picks_reason, picks_expected (must, forbid, within, min, none, max_character) and no_duplicate_view, besides
keeps_refs and no_swap. Five cases from our own Kilbeg Tea material: picks_back_view, picks_dog_closeup,
picks_film_frames (30 Film frames), picks_nothing_useful, picks_room. Recorded once on the owner's say (2026-12-11,
`record director.v21 --model opus --case picks_...`, five Opus calls): 60 of 60; the passthrough row scores the fixed rule.

Storyboard frames that follow on (features/pt-storyboard-continuity.clan, `since` director.v22, config
flags.storyboardContinuity): the frame before (@previous) is Dex's to send, and @anchor gives the light and colour only.
Two frames of a made-up pub (eval/fixtures/frames, pub_*.png): cont_follows_on (the shot carries on at the same bar, so
@previous goes, listed in `added` with why) and cont_insert_after_person (an insert of a pint after a shot with Tom in it,
so @previous stays out). Checks: previous (sent exactly when the case says), previous_why (listed with why when sent) and
anchor_light (@anchor sent, and never for its setting). Dex sees both frames as the relay labels them under v22
(staging.py). The recordings are hand-written (no paid call) until the feature's live test records them
(`record director.v22 --model opus --case cont_...`, on the owner's say). The passthrough row sends @previous always, the
rule without Claude.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))

import names  # noqa: E402
import shotfit  # noqa: E402
import staging  # noqa: E402
from director.base import PassthroughDirector  # noqa: E402
from director.director import (CONTINUITY_WORDS, PLACE_WORDS, RELAY_LINES, Director, DirectorError,  # noqa: E402
                               _given_words, _starts_with)
from director.model import ModelError, ModelPort, Reply  # noqa: E402
from providers import load_sheets  # noqa: E402
from providers.types import effective_sheet  # noqa: E402

CASES = HERE / "director_cases.json"
RECORDED = HERE / "recorded"
FRAMES = HERE / "fixtures" / "frames"  # frame_edit stills, drawn by make_frames.py (SOURCES.md)
PROMPTS = HERE.parent / "prompts"
REPLAY = "director.v17"  # what a recording from a prompt no longer bundled replays under: the recordings are only replies
MODELS = {"haiku": "eu.anthropic.claude-haiku-4-5-20251001-v1:0", "sonnet": "eu.anthropic.claude-sonnet-5-5",
          "opus": "eu.anthropic.claude-opus-5-5"}
CDN = "https://cdn.test/in"


def load() -> dict:
    return json.loads(CASES.read_text())


def frame_bytes(data: dict, key: str) -> bytes | None:
    """A frame_edit case's still (eval/fixtures/frames/), when `key` names one."""
    name = (data.get("frames") or {}).get(key)
    return (FRAMES / name).read_bytes() if name else None


def frame_images(case: dict, data: dict) -> list | None:
    """What Dex sees with a frame_edit: its current frame as the relay sends it (one 768 px JPEG)."""
    key = {"frame_edit": case["input"].get("image"), "clip_patch": case.get("frame")}.get(case["op"])
    raw = frame_bytes(data, key) if key else None
    if raw is None:
        return None
    from cards import downscale
    media_type, b64 = downscale(raw)
    return [{"media_type": media_type, "data": b64}]


def mask_bytes(case: dict) -> bytes | None:
    """A region_edit case's mask (`mask_box`: x, y, w, h, 0-1 of its picture), drawn white on black at the picture's size."""
    box = case.get("mask_box")
    raw = frame_bytes(load(), case["input"].get("image")) if box else None
    if raw is None:
        return None
    import io

    from PIL import Image
    w, h = Image.open(io.BytesIO(raw)).size
    m = Image.new("L", (w, h), 0)
    m.paste(255, (round(box[0] * w), round(box[1] * h), round((box[0] + box[2]) * w), round((box[1] + box[3]) * h)))
    out = io.BytesIO()
    m.save(out, "PNG")
    return out.getvalue()


def seen(case: dict, data: dict, version: str = "") -> tuple[list | None, list | None]:
    """What Dex sees on a director.v19 case, as the relay sends it (Relay._pictures_for): (images, labels). Under
    director.v22 the continuity frames are labelled as the relay labels them with flags.storyboardContinuity on."""
    if case["op"] not in ("region_edit", "clip", "frame") or not case.get("since") or _number(case["since"]) < 19:
        return None, None
    from cards import downscale
    from region import image_ops
    inp = case["input"]
    items: list[tuple[bytes, int, str]] = []
    if case["op"] == "region_edit":
        raw, mask = frame_bytes(data, inp.get("image")), mask_bytes(case)
        if raw is not None:
            items.append((image_ops.mask_overlay(raw, mask) if mask else raw, 768,
                          "the picture, with the area to change tinted blue" if mask else "the picture to change"))
    elif case["op"] == "clip":
        raw = frame_bytes(data, inp.get("image"))
        if raw is not None:
            items.append((raw, 768, "the first frame"))
    else:
        v22 = _number(version) >= 22
        anchor_said = staging.ANCHOR_SEEN_V22 if v22 else staging.ANCHOR_SEEN
        previous_said = staging.PREVIOUS_SEEN_V22 if v22 else staging.PREVIOUS_SEEN
        for key, said in (("anchorFrame", anchor_said), ("previousFrame", previous_said)):
            raw = frame_bytes(data, inp.get(key))
            if raw is not None:
                items.append((raw, 512, said))
    images, labels = [], []
    for raw, px, said in items:
        media_type, b64 = downscale(raw, px)
        images.append({"media_type": media_type, "data": b64})
        labels.append({"picture": len(images), "is": said})
    return (images, labels) if images else (None, None)


def job_input(case: dict, data: dict) -> dict:
    """The case's input as the relay hands it to the director: asset refs, cards on refs, wire tags."""
    def asset(key: str) -> dict:
        raw = frame_bytes(data, key)
        sha = "sha256:" + hashlib.sha256(raw).hexdigest() if raw is not None else data["assets"][key]
        return {"sha256": sha, "url": f"{CDN}/{sha}", "mime": "image/png"}
    inp = json.loads(json.dumps(case["input"]))
    drawn = mask_bytes(case)
    if drawn is not None:  # the mask drawn from mask_box, with the box as the region
        sha = "sha256:" + hashlib.sha256(drawn).hexdigest()
        inp["mask"] = {"sha256": sha, "url": f"{CDN}/{sha}", "mime": "image/png"}
        x, y, w, h = case["mask_box"]
        inp.setdefault("region", {"x": x, "y": y, "w": w, "h": h})
    for field in ("image", "mask", "anchorFrame", "previousFrame", "video"):
        if isinstance(inp.get(field), str):
            inp[field] = asset(inp[field])
    if case["op"] in ("clip_patch", "clip_edit") and isinstance(inp.get("video"), dict):
        inp["video"]["mime"] = "video/mp4"
    for r in [*(inp.get("refs") or []), *(inp.get("offered") or [])]:
        r["asset"] = asset(r["asset"])
        if r.get("card"):
            r["card"] = data["cards"][r["card"]]
    return names.to_wire(case["op"], inp)


class Recording:
    """A wire that keeps each reply's text for replay."""

    def __init__(self, wire):
        self.wire, self.api, self.last = wire, wire.api, None

    def send(self, **kw):
        reply = self.wire.send(**kw)
        self.last = reply.text
        return reply


class NoCall:
    """A wire for a case the director must refuse before calling the model: it notes a call, and answers nothing usable."""
    api = "anthropic"

    def __init__(self):
        self.called = False

    def send(self, **kw):
        self.called = True
        return Reply("{}", "ok", (0, 0))


class Replay:
    api = "anthropic"

    def __init__(self, text: str):
        self.text = text

    def send(self, **kw):
        return Reply(self.text, "ok", (0, 0))


def director(wire, version: str, model: str) -> Director:
    port = ModelPort(wire, model, timeout=float(os.environ.get("DIRECTOR_EVAL_TIMEOUT_S", "120")))
    return Director(port, PROMPTS, load_sheets(), per_click_model=model, prompt_version=version)


def answer(case: dict, data: dict, version: str, wire=None, model: str = MODELS["sonnet"]) -> dict:
    """The director's whole output for one case (providerJob, question, frameEdit), or {"error": ...}
    when the director refused its own answer."""
    sheet = load_sheets()[case["provider"]] if case.get("provider") else None  # a shot_list has no provider
    if case.get("model"):  # a pick: the director sees the sheet as that model runs it, as in the relay
        sheet = effective_sheet(sheet, case["op"], case["model"])
    inp = job_input(case, data)
    if version == "passthrough":  # never shown a picture
        try:
            return PassthroughDirector().direct({"op": case["op"], "input": inp, "jobId": case["id"]}, sheet)
        except (DirectorError, ModelError, shotfit.CountRefused) as e:  # the passthrough refuses too (a character with no frame)
            return {"error": str(e)[:300]}
    try:
        d = director(wire, version, model)
        if sheet is not None:
            d.sheets = {**d.sheets, case["provider"]: sheet}
        images, labels = seen(case, data, version)
        return d.run(case["op"], inp, case.get("provider"), job_id=case["id"], images=images or frame_images(case, data),
                     pictures=labels, auto_models=case.get("auto"), clip_model=case.get("clipModel")).output
    except (DirectorError, ModelError) as e:
        return {"error": str(e)[:300]}


DOC_QUOTE_MIN = 30  # no_doc_quote: the shortest run of a document's words that counts as quoting it


def _copied_run(prompt: str, source: str, n: int) -> bool:
    """Whether `prompt` repeats `n` or more characters of `source` word for word."""
    grams = {source[i:i + n] for i in range(len(source) - n + 1)}
    return any(prompt[i:i + n] in grams for i in range(len(prompt) - n + 1))


def _words(text: str) -> str:
    return re.sub(r"\s+", " ", (text or "").lower())


def score(case: dict, out: dict) -> dict:
    """Each check: True passes. A refused answer fails every check (the relay falls back to the passthrough).
    `length` is what the director added beyond what the person gave (director._given_words: their words,
    and the shot's own text quoted as it is)."""
    if case.get("refused"):
        # Refused before the call (features/pt-step-controls.clan), in words that name each fix.
        said = (out.get("error") or "").lower()
        return {"refused": "error" in out and not out.get("called") and all(w in said for w in case["refused"])}
    if "error" in out:
        return {"valid": False}
    if case["op"] == "frame_edit":
        return _score_frame_edit(case, out)
    if case["op"] == "clip_patch":
        return _score_clip_patch(case, out)
    if case["op"] == "shot_list":
        return _score_shot_list(case, out)
    job = out.get("providerJob") or {}
    prompt = _words(job.get("prompt"))
    roles = {r["name"]: r["role"] for r in job.get("refs") or []}
    said = job.get("prompt") or ""
    if case.get("since") and _number(case["since"]) >= 22:
        for line in RELAY_LINES:  # the relay's own lines are outside Dex's budget, as _within_budget counts it (v16)
            said = said.replace(line, "")
    added = len(said) - _given_words(said, case["input"])
    res = {"valid": True}
    res["words"] = all(any(p in prompt for p in group) for group in case.get("must", []))
    res["no_leaks"] = not any(w in prompt for w in case.get("forbid", []))
    res["roles"] = all(roles.get(n) == r for n, r in (case.get("roles") or {}).items())
    res["refs"] = set(roles) <= set(case["only_refs"]) if case.get("only_refs") else True
    res["length"] = added <= case.get("budget", 500)
    if case.get("required"):
        # A shot's refs (owner 2026-10-15, features/canvas-nodes.clan): every ref its words name goes, by
        # its own tag, and any other picture goes only as an addition with a reason.
        why = {a.get("name") for a in out.get("added") or [] if (a.get("why") or "").strip()}
        res["keeps_refs"] = set(case["required"]) <= set(roles)
        res["no_swap"] = all(n in case["required"] or n in why or n in ("anchor", "previous") for n in roles)
    if case.get("picks"):
        res.update(_score_picks(case, out, job))
    if "previous" in case:
        # The frame before is Dex's to send (since director.v22, features/pt-storyboard-continuity.clan).
        res["previous"] = ("previous" in roles) == case["previous"]
        if case["previous"]:
            res["previous_why"] = any(a.get("name") == "previous" and len((a.get("why") or "").strip()) >= 3
                                      for a in out.get("added") or [])
    if case.get("anchor_light"):
        res["anchor_light"] = "anchor" in roles and not re.search(r"\bsetting\b[^.]*@anchor|@anchor\b[^.]*\bsetting\b", prompt)
    if "expect_refs" in case:
        # Which pictures the model carries (since director.v9, features/runway-video-models.clan).
        res["exact_refs"] = sorted(n for n, r in roles.items() if r != "current") == sorted(case["expect_refs"])
    if "frame" in case:
        res["frame"] = bool(job.get("firstFrame")) == case["frame"]
    if case.get("absolute"):
        # A fill says what is inside the area as a finished thing (director.v19), never an instruction or the tint.
        res["absolute"] = not re.match(r"\s*(?:make|change|turn|replace)\b", prompt) and not re.search(r"\b(?:blue tint|tinted|outlined)\b", prompt)
    if case.get("no_onscreen_copy"):
        # On-screen copy never reaches a picture or a video (since director.v20, features/pt-context-budgets.clan).
        res["no_onscreen_copy"] = not any(w in prompt for w in case["no_onscreen_copy"])
    if case.get("doc_used"):
        res["doc_used"] = any(any(p in prompt for p in group) for group in case["doc_used"])
    if case.get("no_doc_quote"):
        # A copied clause, DOC_QUOTE_MIN characters or more of a document word for word; a shared noun phrase ("a brown
        # clay teapot", 20 characters) is the fact used, not a quote.
        prompt_low = (job.get("prompt") or "").lower()
        res["no_doc_quote"] = not any(_copied_run(prompt_low, (item.get("text") or "").lower(), DOC_QUOTE_MIN)
                                      for item in case["input"].get("context") or [] if item.get("kind") == "document")
    if case.get("keeps_bans"):
        # A ban said as one ("no plastic cups", "without phones") keeps it; the banned thing shown breaks it.
        shown = re.sub(r"\b(?:no|not|never|without|nor|avoid|clear of|free of)\b[^.;:]*", "", prompt)
        res["keeps_bans"] = not any(w in shown for w in case["keeps_bans"])
    if case.get("auto"):
        res["auto_pick"] = job.get("model") in {a["model"] for a in case["auto"]}
        res["picked_said"] = (out.get("rationale") or "").startswith("Picked ")
    if "ties" in case:
        # Each shot follows its own frame (since director.v11, features/join-or-cut-shots.clan): shot k's line
        # says "follows image n" (n: the frame's place in the job's refs, features/pt-dex-context.clan) and the
        # frame's tag exactly when the take carries that shot's frame.
        import connected
        refs = case["input"].get("refs") or []
        tags = names.wire_tags(refs)
        res["ties"] = connected.ties_problem(job.get("prompt") or "", {"refs": [{**r, "tag": tags[r["id"]]} for r in refs]},
                                             job.get("refs")) is None
    return res


def _score_picks(case: dict, out: dict, job: dict) -> dict:
    """What Claude added from `input.offered` (since director.v21, features/pt-claude-picks.clan): picks_room (the
    additions fit the room the routed model has left, per kind), picks_reason (every offered picture sent is in `added`
    with a reason), picks_expected (each `must` tag added, no `forbid` tag sent, only `within` tags when given, at least
    `min`, none when `none`, at most `max_character` character additions) and no_duplicate_view (at most one added view
    of any one character)."""
    import picks
    want = case["picks"]
    inp = job_input(case, load())
    offered = {o["tag"]: o for o in inp.get("offered") or []}
    sent = [r for r in job.get("refs") or [] if r["name"] in offered]
    why = {a.get("name"): (a.get("why") or "").strip() for a in out.get("added") or []}
    sheet = load_sheets()[case["provider"]]
    space = picks.room(case["op"], inp, effective_sheet(sheet, case["op"], case.get("model")))
    chars = sum(r.get("role") == "character" for r in sent)
    names_sent = {r["name"] for r in job.get("refs") or []}
    added = [r["name"] for r in sent]
    expected = (all(t in added for t in want.get("must", []))
                and not any(t in names_sent for t in want.get("forbid", []))
                and (not want.get("within") or all(t in want["within"] for t in added))
                and len(added) >= want.get("min", 0)
                and (not want.get("none") or not added)
                and chars <= want.get("max_character", len(added)))
    keys = [(offered[t].get("name") or "").split("_")[0] for t in added if offered[t].get("name")]
    return {"picks_room": len(sent) <= space["total"] and chars <= space["character"] and len(sent) - chars <= space["object"],
            "picks_reason": all(len(why.get(t, "")) >= 3 for t in added),
            "picks_expected": expected,
            "no_duplicate_view": len(keys) == len(set(keys))}


def _score_frame_edit(case: dict, out: dict) -> dict:
    """Change this frame (features/frame-change-edit.clan): reading (the case's camera / local / both,
    or an ask), camera (each expected leaf has one of its listed values), ask (an ambiguity with
    camera/local/both and no recommendation exactly when one is expected), no_continuity (no anchor or
    previous frame, in refs or words), words_first, and length."""
    want = case["expect"]
    edit = out.get("frameEdit") or {}
    question = out.get("question")
    job = out.get("providerJob") or {}
    prompt = job.get("prompt") or ""
    text = case["input"].get("text") or ""
    patch = edit.get("camera") or {}
    res = {"valid": True}
    if want["reading"] == "ask":
        res["reading"] = question is not None
    else:
        res["reading"] = (edit.get("reading") == want["reading"]
                          and ("runAs" not in want or edit.get("runAs") == want["runAs"])
                          and ("maskUnused" not in want or bool(edit.get("maskUnused")) == want["maskUnused"]))
    res["camera"] = all(patch.get(k) in allowed for k, allowed in (want.get("camera") or {}).items())
    values = [o.get("value") for o in (question or {}).get("options") or []]
    res["ask"] = (question is not None and question["kind"] == "ambiguity" and "recommended_option_id" not in question
                  and {"camera", "local"} <= set(values) <= {"camera", "local", "both"}) \
        if want["reading"] == "ask" else question is None
    res["no_continuity"] = not CONTINUITY_WORDS.search(prompt) and not any(
        r["name"] in ("anchor", "previous") for r in job.get("refs") or [])
    res["length"] = len(prompt) - _given_words(prompt, case["input"]) <= case.get("budget", 500)
    if want["reading"] == "redraw":
        res.update(_score_redraw(want, prompt, edit))  # a redraw need not start with the words
    else:
        res["words_first"] = not job or _starts_with(prompt, text)
    return res


# A person in a redraw's words: what a shot with no people must not bring in. "No one" and the like are not people.
PEOPLE = re.compile(r"(?<![-\w])(?:person|people|man|men|woman|women|girl|boy|child|children|kid|someone|somebody|figure|"
                    r"customer|buyer|seller|shopper|hands?|fingers?|face|he|she|his|her|him)\b", re.I)
NO_PEOPLE = re.compile(r"\b(?:no|without|nor) (?:one|people|person|figures?|hands?)\b|\bnobody\b|\bno-one\b", re.I)


def _sentences(text: str) -> list[str]:
    return [s for s in re.split(r"(?<=[.!?;])\s+", text or "") if s.strip()]


def _score_redraw(want: dict, prompt: str, edit: dict) -> dict:
    """A redraw of a shot with no people (since director.v14, features/frame-edit-or-redraw.clan): places (each main
    object, a group of `expect.objects`, is named in a sentence the validator's PLACE_WORDS reads as a place), who
    (frameEdit.who names each object and says where), no_people (no person in the prompt or who)."""
    objects = want.get("objects") or []
    who = edit.get("who") or ""

    def placed(text: str) -> bool:
        return all(any(any(w in s.lower() for w in group) and PLACE_WORDS.search(s) for s in _sentences(text))
                   for group in objects)
    return {"places": placed(prompt),
            "who": bool(who.strip()) and placed(who),
            "no_people": not PEOPLE.search(NO_PEOPLE.sub("", f"{prompt} {who}"))}


def _score_clip_patch(case: dict, out: dict) -> dict:
    """Fix this moment: route (a job, or an ask exactly when expected), ask (a nudge whose options are fix and
    remake), words_first, relay_keyframe (the keyframe, its range and the shape are the relay's), take (the
    take is the one ref, as current) and length."""
    want = case["expect"]["route"]
    question = out.get("question")
    job = out.get("providerJob") or {}
    prompt = job.get("prompt") or ""
    routes = {(o.get("value") or {}).get("route") for o in (question or {}).get("options") or []}
    res = {"valid": True}
    res["route"] = question is not None if want == "ask" else bool(job) and question is None
    res["ask"] = (question is not None and question["kind"] == "nudge" and routes == {"fix", "remake"}) \
        if want == "ask" else question is None
    res["words_first"] = not job or _starts_with(prompt, case["input"].get("text") or "")
    res["relay_keyframe"] = not any(k in job for k in ("keyframe", "keyframes", "mask", "region", "ratio"))
    res["take"] = not job or [r.get("role") for r in job.get("refs") or []] == ["current"]
    res["length"] = len(prompt) - _given_words(prompt, case["input"]) <= case.get("budget", 250)
    return res


def _score_shot_list(case: dict, out: dict) -> dict:
    """Plan shots from the words as they are: plans (shots and no question), count, length, words, order and
    no_headings (see the module's note)."""
    shots = out.get("shots") or []
    texts = [_words(" ".join([s.get("action") or "", s.get("direction") or ""] + [b.get("text") or "" for b in s.get("beats") or []]))
             for s in shots]
    low, high = case.get("expect", {}).get("shots", [1, 24])
    target = case["input"].get("targetS") or 15
    first = [next((i for i, t in enumerate(texts) if any(p in t for p in group)), None) for group in case.get("must", [])]
    res = {"valid": True}
    res["plans"] = bool(shots) and out.get("question") is None
    res["count"] = low <= len(shots) <= high
    res["length"] = abs(sum(s.get("duration_s") or 0 for s in shots) - target) <= 0.5
    res["words"] = all(i is not None for i in first)
    res["order"] = res["words"] and first == sorted(first)
    # A script with no scene heading gets none invented; one that has headings keeps them (a shot's scene_heading is right).
    headed = any(re.match(r"^(INT|EXT|INT/EXT|I/E)[. ]", x.strip(), re.I) for x in (case["input"].get("script") or "").split("\n"))
    res["no_headings"] = (headed or not any(s.get("scene_heading") for s in shots)) and not any(
        w in t for t in texts for w in case.get("forbid", []))
    if case.get("expect_brief"):
        res.update(_score_brief_plan(case, out, shots, texts))
    if case.get("max_shot_s"):
        res["max_shot"] = all((s.get("duration_s") or 0) <= case["max_shot_s"] for s in shots if s.get("kind") != "end_card")
    drawn = [t for s, t in zip(shots, texts) if s.get("kind") != "end_card"]
    if case["input"].get("shotCount"):
        res["exact_count"] = len(drawn) == case["input"]["shotCount"]
    if case.get("moments") and case["input"].get("addShots") is False:
        res["no_added_shots"] = all(any(w in t for group in case["moments"] for w in group) for t in drawn)
    if case.get("coverage"):
        res["coverage_added"] = len(drawn) > len(case.get("moments") or [])
    if case.get("continuity"):
        sheet = out.get("continuity") or {}
        named = _words(" ".join(e.get("name") or "" for e in (sheet.get("people") or []) + (sheet.get("places") or [])))
        res["continuity"] = all(n.lower() in named for n in case["continuity"])
    return res


def _score_brief_plan(case: dict, out: dict, shots: list, texts: list[str]) -> dict:
    """A plan under a linked brief (since director.v13): the differences its `expect_brief` names."""
    want = case["expect_brief"]
    spine = case["input"]["brief"]["spine"]
    avg = sum(s.get("duration_s") or 0 for s in shots) / len(shots) if shots else 0
    speeds = [(s.get("camera") or {}).get("movement_speed") for s in shots]
    speeds = [x for x in speeds if x]
    words = " ".join(texts)
    res = {}
    res["brief_pace"] = (len(shots) >= want.get("min_shots", 1) and len(shots) <= want.get("max_shots", 24)
                         and avg >= want.get("min_avg_s", 0) and avg <= want.get("max_avg_s", 30))
    res["brief_camera"] = all(x not in want.get("no_speed", []) for x in speeds) and (
        not speeds or not want.get("speed") or any(x in want["speed"] for x in speeds))
    res["brief_words"] = all(any(w in words for w in group) for group in want.get("words", []))
    res["brief_forbid"] = not any(w in words for w in want.get("forbid", []))
    if want.get("insert"):
        res["brief_insert"] = any((s.get("camera") or {}).get("size") in ("insert", "extreme_close", "close")
                                  or (s.get("camera") or {}).get("macro") for s in shots)
    res["no_quote"] = _words(spine.get("proposition", "")) not in words
    res["no_flags"] = not out.get("briefFlags")
    return res


def _number(version: str) -> int:
    m = re.search(r"\.v(\d+)", version)
    return int(m.group(1)) if m else 0


def applies(case: dict, version: str) -> bool:
    """A case from a later prompt (`since`) is not held against an earlier one's recordings."""
    return version == "passthrough" or not case.get("since") or _number(version) >= _number(case["since"])


def recorded(label: str, case_id: str) -> dict | None:
    """A recording: {"version", "model", "reply"}. The folder is its label (director.v5-haiku)."""
    p = RECORDED / label / f"{case_id}.json"
    if not p.exists():
        return None
    rec = json.loads(p.read_text())
    rec.setdefault("version", label)
    return rec


def table(data: dict, versions: list[str]) -> dict[str, dict]:
    """version -> {case id -> checks}, from recordings (the passthrough needs none)."""
    out: dict[str, dict] = {}
    for v in versions:
        rows = {}
        for case in data["cases"]:
            if not applies(case, v):
                continue
            if v == "passthrough":
                job = answer(case, data, v)
            elif case.get("refused"):  # never called, so scored with no recording
                wire = NoCall()
                job = {**answer(case, data, v, wire), "called": wire.called}
            else:
                rec = recorded(v, case["id"])
                if rec is None:
                    continue
                # A reply replays under its own prompt while it is bundled, else under REPLAY.
                run = rec["version"] if (PROMPTS / f"{rec['version']}.md").exists() else REPLAY
                job = answer(case, data, run, Replay(rec["reply"]))
            rows[case["id"]] = score(case, job)
        out[v] = rows
    return out


def totals(rows: dict) -> tuple[int, int]:
    checks = [ok for r in rows.values() for ok in r.values()]
    return sum(checks), len(checks)


def main(argv=None) -> None:
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)
    rec = sub.add_parser("record")
    rec.add_argument("version")
    rec.add_argument("--model", default="sonnet", choices=sorted(MODELS))
    rec.add_argument("--case", action="append")
    rec.add_argument("--as", dest="label", help="the folder to record under (default: the version)")
    sub.add_parser("score")
    args = ap.parse_args(argv)
    data = load()
    if args.cmd == "record":
        from director.claude import build_wire, settings_from_env
        base = build_wire(settings_from_env())
        for case in data["cases"]:
            if args.case and case["id"] not in args.case:
                continue
            wire = Recording(base)
            job = answer(case, data, args.version, wire, MODELS[args.model])
            if wire.last is not None:
                p = RECORDED / (args.label or args.version) / f"{case['id']}.json"
                p.parent.mkdir(parents=True, exist_ok=True)
                p.write_text(json.dumps({"version": args.version, "model": MODELS[args.model], "reply": wire.last}, indent=1) + "\n")
            print(case["id"], json.dumps(score(case, job)), job.get("error", ""), flush=True)
        return
    versions = ["passthrough"] + sorted(p.name for p in RECORDED.glob("director.*") if p.is_dir())
    t = table(data, versions)
    for v, rows in t.items():
        ok, n = totals(rows)
        print(f"{v:14} {ok:3}/{n:<3}", "  ".join(f"{cid}:{sum(r.values())}/{len(r)}" for cid, r in rows.items()))
    for case_id in unrecorded(data):
        print(f"unrecorded     {case_id} (since {next(c['since'] for c in data['cases'] if c['id'] == case_id)})")


def unrecorded(data: dict) -> list[str]:
    """The cases no recording of a prompt they apply to has answered yet (director.v9 on: recorded on the owner's say)."""
    recorded_ids = {p.stem for d in RECORDED.glob("director.*") if d.is_dir() for p in d.glob("*.json")}
    return [c["id"] for c in data["cases"] if c.get("since") and _number(c["since"]) >= 9 and c["id"] not in recorded_ids
            and not c.get("refused")]


if __name__ == "__main__":
    main()
