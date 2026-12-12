"""Video and audio files sent as themselves (features/pt-media-inputs.clan, part 2).

A clip's linked media (JobInput.media) go to the model as themselves only where its capability sheet says it takes them
(contracts/capabilities/<provider>.json models.<id>.media): a video linked as `motion` as a reference video, an audio
file linked as `voice` as a reference audio, beside a first frame (withFrame: image_to_video) or on a clip from words
alone (withoutFrame: text_to_video), at most `max` items and `totalS` seconds of each kind. Everything else (an
`input` or a `track` link, or a model that does not take that kind there) goes as words (JobInput.context, part 1) and
never refuses a job.

    sendable(inp, sheet, model)          -> the items that go as themselves on `model`
    problems(inp, sheet, model, label)   -> why the clip cannot go on `model` as asked, or None
    takes(inp, sheet, model)             -> {kind: bool} for the kinds this clip would send as themselves
    wanted_kinds(inp)                    -> the kinds this clip has as motion or voice
    windowed(inp)                        -> the items whose window is not the whole file (stitch cuts those once)

`sheet` is the provider's whole sheet (its `models` catalogue).
"""

from __future__ import annotations

USES = {"video": "motion", "audio": "voice"}
NOUN = {"video": "motion", "audio": "voice"}
WHOLE_SLACK = 0.05  # a window within this of the file's ends is the whole file


def model_media(sheet: dict | None, model: str | None) -> dict:
    return ((((sheet or {}).get("models") or {}).get(model or "") or {}).get("media")) or {}


def label_of(sheet: dict | None, model: str | None) -> str:
    m = (((sheet or {}).get("models") or {}).get(model or "")) or {}
    return m.get("familyLabel") or m.get("label") or (model or "this model")


def seconds(item: dict) -> float:
    w = item.get("window")
    if w:
        return max(0.0, float(w["outS"]) - float(w["inS"]))
    return float(item.get("durationS") or 0)


def is_whole(item: dict) -> bool:
    w = item.get("window")
    if not w:
        return True
    return float(w["inS"]) <= WHOLE_SLACK and float(w["outS"]) >= float(item.get("durationS") or 0) - WHOLE_SLACK


def _goes(item: dict) -> bool:
    return USES.get(item.get("kind")) == item.get("use")


def wanted_kinds(inp: dict) -> list[str]:
    """The kinds this clip has linked as motion or voice, in a stable order."""
    kinds = {m.get("kind") for m in inp.get("media") or [] if _goes(m)}
    return [k for k in ("video", "audio") if k in kinds]


def _with_frame(inp: dict) -> bool:
    return bool(inp.get("image"))


def sendable(inp: dict, sheet: dict | None, model: str | None) -> list[dict]:
    block = model_media(sheet, model)
    frame = _with_frame(inp)
    out = []
    for item in inp.get("media") or []:
        if not _goes(item):
            continue
        b = block.get(item["kind"])
        if not b or not (b.get("withFrame") if frame else b.get("withoutFrame")):
            continue
        out.append(item)
    return out


def takes(inp: dict, sheet: dict | None, model: str | None) -> dict:
    sent = {m["kind"] for m in sendable(inp, sheet, model)}
    return {k: k in sent for k in wanted_kinds(inp)}


def windowed(inp: dict) -> list[dict]:
    return [m for m in inp.get("media") or [] if _goes(m) and not is_whole(m)]


def _shot_s(inp: dict) -> float | None:
    shot = inp.get("shot") or {}
    s = shot.get("duration_s") or inp.get("targetS")
    return float(s) if s else None


def _words(inp: dict) -> str:
    return (str((inp.get("shot") or {}).get("action") or "") + " " + str(inp.get("text") or "")).strip()


def _secs(x: float) -> str:
    return f"{x:.1f}"


def problems(inp: dict, sheet: dict | None, model: str | None, label: str | None = None) -> str | None:
    """Why this clip cannot be made on `model` with its media as asked, in the person's words; None when it can.
    Only what would go as themselves is checked."""
    sent = sendable(inp, sheet, model)
    if not sent:
        return None
    label = label or label_of(sheet, model)
    block = model_media(sheet, model)
    for kind in ("video", "audio"):
        items = [m for m in sent if m["kind"] == kind]
        if not items:
            continue
        b = block[kind]
        if len(items) > int(b["max"]):
            return (f"{len(items)} {NOUN[kind]} files: {label} takes {int(b['max'])} at most. Unlink one.")
        total = sum(seconds(m) for m in items)
        if total > float(b["totalS"]) + 1e-6:
            return (f"{_secs(total)} s of {NOUN[kind]}: {label} takes up to {float(b['totalS']):g} s. "
                    f"Drag a handle to {float(b['totalS']):g} s or less.")
        if b.get("needsWords") and not _words(inp):
            return f"{label} takes a voice only with words. Write the shot's words first."
    shot = _shot_s(inp)
    if shot:
        for m in sent:
            if m["kind"] == "audio" and seconds(m) > shot + 1e-6:
                return f"The voice is {_secs(seconds(m))} s; the shot is {shot:g} s. Trim the voice or make the shot longer."
    return None


def ref_video_s(inp: dict, sheet: dict | None, model: str | None) -> float:
    """The seconds of reference video `model` reads as itself (the price of some: Seedance, Hailuo, Omni)."""
    return round(sum(seconds(m) for m in sendable(inp, sheet, model) if m["kind"] == "video"), 3)


def words_note(inp: dict, sheet: dict | None, model: str | None) -> str:
    """What a picked model cannot take goes as words, and History says so: "Veo 3.1 can't take the video itself: it goes as
    words and 3 stills." Empty when everything wanted goes as itself (or nothing is wanted)."""
    t = takes(inp, sheet, model)
    missing = [k for k, ok in t.items() if not ok]
    if not missing:
        return ""
    label = label_of(sheet, model)
    parts = []
    if "video" in missing:
        parts.append(f"{label} can't take the video itself: it goes as words and 3 stills.")
    if "audio" in missing:
        parts.append(f"{label} can't take the voice itself: it goes as the words typed for it.")
    return " ".join(parts)


def switch_reason(inp: dict, sheet: dict | None, chosen: str, instead: str | None) -> str:
    """Why Auto switched to a model that takes the media themselves: "Auto: WAN 3 for this shot, not Veo 3.1. WAN 3 takes
    the motion and the voice themselves; Veo 3.1 would get only words and 3 stills." Empty when it did not switch."""
    if not instead or instead == chosen:
        return ""
    kinds = wanted_kinds(inp)
    if not kinds:
        return ""
    a, b = label_of(sheet, chosen), label_of(sheet, instead)
    what = " and ".join(f"the {NOUN[k]}" for k in kinds)
    lost = [k for k, ok in takes(inp, sheet, instead).items() if not ok]
    if "video" in lost and "audio" in lost:
        would = "only words and 3 stills"
    elif "video" in lost:
        would = "the motion only as words and 3 stills"
    else:
        would = "the voice only as the words typed for it"
    return f"Auto: {a} for this shot, not {b}. {a} takes {what} themselves; {b} would get {would}."
