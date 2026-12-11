"""Picture controls (deck-picture-controls, Sai 2026-12-01): the enough-pictures check, the version history of each picture slot, and the
free Review actions. No network here: the paid actions (Try again, Change this picture, Make final) and the gap fill are made by
``deck.imagegen`` (run_picture_actions, step mode ``auto``), which records what they make in this module's store.

Mirrors the Production Tool (production-tool/web/src/stages/ShotBooth.tsx, imageEditor/apply.ts, contracts/document.schema.json frame):

* A slot's versions are ``{version, parent, kind, asset, job_id, model, edits[], picked_at, ...}``; kind is production, brand, generated,
  edited, original or upload. The current version is the one with the latest ``picked_at`` (ties: the higher version). Picking an old one is
  free (a document write the next build applies). A version is never dropped, except by an explicit Delete of a generated or edited one,
  and its job and cost stay in the ledger.
* The first time a person acts on a slot, the picture it shows is saved as v1: kind ``original`` for a Production, Brand Clan or uploaded
  picture (Production's rule for a canvas picture's first edit), ``generated`` for one the deck made.
* Try again and Change this picture come back as a proposal: Apply picks it (the old version stays), Keep both keeps it unpicked,
  Discard drops it from the strip (its job and cost stay). Make final upscales the current picture and is applied at once.

The history lives in ``<images cache>/versions.json`` with the files under ``versions/`` (the cache is keyed by document on the server, so
a rebuild keeps it); deck.json gets a compact copy on each slot (``image.versions``). Review reads ``<out>/pictures.json`` (pictures_view):
the line, the versions with thumbnails, the proposal and what each action may do. No price is shown on any action (owner, 2026-10-13, as in
Production): what a picture cost is in the history and in the one spend line against the cap.
"""
from __future__ import annotations

import base64
import hashlib
import io
import json
import os
import re
import shutil
from datetime import datetime, timezone
from pathlib import Path

from . import images, spec

#: Production's Runway models for pictures, copied from production-tool/contracts/capabilities/runway.json (ops generate, frame_edit,
#: upscale) because the engine's image copies engine/ only. ``test_picture_controls`` checks they agree with that file when it is present.
OPS = {"generate": {"model": "gemini_image3_pro", "fallback": "gemini_image3.1_flash", "size": "1K"},
       "frame_edit": {"model": "gemini_image3_pro", "size": "1K"},
       "upscale": {"model": "magnific_precision_upscaler_v2", "scale": 2}}
#: Credits per call, from the same file's models[...].pricing (contracts/pricing.py computes the same numbers); $0.01 a credit.
CREDITS = {"gemini_image3_pro": {"1K": 20, "2K": 20, "4K": 40}, "gemini_image3.1_flash": {"512": 5, "1K": 7, "2K": 11, "4K": 16},
           "magnific_precision_upscaler_v2": {"image": 25, "over_px": 4096, "over_px_credits": 150}}
USD_PER_CREDIT = 0.01
#: The model names Review shows in the send tray ("<model> on Runway"), as runway.json labels them.
LABELS = {"gemini_image3_pro": "Gemini 3 Pro", "gemini_image3.1_flash": "Gemini 3.1 Flash",
          "magnific_precision_upscaler_v2": "Magnific Precision Upscaler v2"}
#: The slide types that want a picture when presented (the picture-taking types of deck-more-pictures). The proposition is optional
#: (spec.OPTIONAL_PICTURE_TYPES: a picture only when Production or the Brand Clan gives one, never made) and a territory keeps its frames.
WANT_TYPES = ("title", "idea", "audience", "real_question", "execution", "insight")
#: deck-type-flows step 6 (owner, 10 Dec 2026): the insight's picture is the person in their moment, made for the deck; no Production or
#: Brand Clan picture fills it. So it is wanted only where the type lets generation make it (recipe pictures.generate ``all``): a credentials
#: deck (cover only) or a tender (none) is never left one short that nothing could fill.
MADE_ONLY_TYPES = ("insight",)
#: Brand work (Production's BrandChoice): a slide showing the work made for the brand. Only there do the palette words go in as accents.
BRAND_WORK_TYPES = ("execution", "product", "solution")
KINDS = ("production", "brand", "generated", "edited", "original", "upload")
#: The actions a build request may carry in review.pictures['<slide>.<slot>'] = {action, by, at, ...}. The older words are read as the new.
PAID = ("try_again", "change", "final")
FREE = ("pick", "apply", "keep_both", "discard", "delete", "replace", "remove")
ALIASES = {"regenerate": "try_again", "edit": "change", "restore": "pick"}
REF = re.compile(r"^(s[0-9]{2,3})\.([a-z][a-z0-9_]{1,23})$")
STORE = "versions.json"
VIEW = "pictures.json"
THUMB_W = 240
#: deck.from.kind of a version kind (an original keeps its source's).
FROM_KIND = {"production": "production", "brand": "brand", "upload": "upload", "generated": "generated", "edited": "generated"}
WORDS = {"production": "Production", "brand": "Brand Clan", "generated": "Made", "edited": "Changed", "original": "Original", "upload": "Yours"}
REMOVED_REASON = "A person removed this picture, so the slide uses its text layout. Pick a version to bring a picture back."


class ControlError(ValueError):
    """An action the engine refuses; the message says why in plain words."""


#: Owner 2026-12-10: a picture the check flagged is never drawn (images.may_draw); Review says so on its slot.
FLAGGED_MESSAGE = "Not on the slide: the picture check flagged it for a person. Look at it here, then pick another version, change it or remove it"


def now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def credits_for(model: str, size: str = "1K") -> int:
    return int(CREDITS[model][size])


def usd_for(model: str, size: str = "1K") -> float:
    return round(credits_for(model, size) * USD_PER_CREDIT, 4)


def upscale_credits(width: int, height: int, scale: int = OPS["upscale"]["scale"]) -> int:
    """What Make final costs for a picture this size: 25 credits, 150 when the output passes 4096 px (runway.json's overPx)."""
    c = CREDITS["magnific_precision_upscaler_v2"]
    return c["over_px_credits"] if max(int(width), int(height)) * scale > c["over_px"] else c["image"]


def fill_model(left_usd: float) -> str | None:
    """The model a new picture (gap fill, Try again) uses with ``left_usd`` under the cap: Gemini 3 Pro, else Gemini 3.1 Flash when only it
    fits (runway.json's generate op and its alternate), else None (capped out)."""
    g = OPS["generate"]
    for m in (g["model"], g["fallback"]):
        if usd_for(m, g["size"]) <= left_usd + 1e-9:
            return m
    return None


# ---------------------------------------------------------------------------------------------------------- the cap and its one raise

#: The per-deck picture cap (owner, 2026-12-05, decisions 11 and 14): $2.00 by default, never above jobs.CAP_MAX_USD without a raise. A person may
#: raise it ONCE for a deck, as a recorded decision {by, at, usd}: by at most CAP_RAISE_MAX_USD, never past CAP_CEILING_USD, which is then the
#: deck's hard ceiling. The raise is kept beside the spend ledger under the deck's id, so a copied stages folder or a rebuild cannot raise it twice.
CAP_RAISE_MAX_USD = 1.0
CAP_CEILING_USD = 3.0
RAISE_KIND = "cap_raise"


def deck_cap(cap_usd=None, raise_usd: float = 0.0) -> float:
    """This deck's picture cap: ``--cap-usd`` (default $2.00), never above jobs.CAP_MAX_USD, lowered by NAPKIN_DECK_IMAGES_MAX_USD; then the deck's
    one recorded raise on top, never past CAP_CEILING_USD."""
    from visuals import jobs   # noqa: PLC0415
    base = min(float(cap_usd if cap_usd is not None else jobs.CAP_DEFAULT_USD), jobs.CAP_MAX_USD,
               float(os.environ.get("NAPKIN_DECK_IMAGES_MAX_USD") or jobs.CAP_DEFAULT_USD))
    return min(base + float(raise_usd), CAP_CEILING_USD) if raise_usd else base


def read_raise(raw) -> dict:
    """A person's raise of the cap, ``{by: human:<id>, at, usd}`` with 0 < usd <= CAP_RAISE_MAX_USD; ControlError (in words) otherwise."""
    if not isinstance(raw, dict):
        raise ControlError("picture_cap_raise must be {by: human:<id>, at, usd}: a person's recorded raise of this deck's picture cap")
    by, at, usd = raw.get("by"), raw.get("at"), raw.get("usd")
    if not (isinstance(by, str) and by.startswith("human:") and len(by) > 6):
        raise ControlError("picture_cap_raise.by must be the person who raised the cap, human:<id>")
    if not (isinstance(at, str) and at.strip()):
        raise ControlError("picture_cap_raise.at must say when the cap was raised")
    # above 0 once rounded to cents: a raise that records as $0.00 would use the deck's one raise for nothing
    if isinstance(usd, bool) or not isinstance(usd, (int, float)) or not (0 < round(float(usd), 2) <= CAP_RAISE_MAX_USD + 1e-9):
        raise ControlError(f"picture_cap_raise.usd must be above 0 and at most {CAP_RAISE_MAX_USD:.2f}: the cap is raised once, by up to "
                           f"${CAP_RAISE_MAX_USD:.2f}, to ${CAP_CEILING_USD:.2f} at most")
    return {"by": by, "at": at.strip(), "usd": round(float(usd), 2)}


def raises_path(ledger_path) -> Path:
    """The raise file beside a deck's spend ledger (never inside a stages folder or the images cache)."""
    p = Path(ledger_path)
    return p.with_name(p.stem + ".raises.jsonl")


def settle_raise(path, deck_id: str, base_cap: float, asked: dict | None) -> dict | None:
    """The deck's one raise of its cap. The first raise asked is recorded (under the file lock) unless the base cap plus it would pass
    CAP_CEILING_USD; a recorded raise stays for every later build; the same raise sent again is the one recorded; a different one is refused,
    as is one past the ceiling. Returns None when there is no raise, else ``{by, at, usd, recorded_at}`` of the raise that applies (usd 0 when
    none does) with ``refused`` (in words) and ``asked`` when the one asked was not taken. Nothing is sent or spent."""
    from visuals import jobs   # noqa: PLC0415
    led = jobs.Ledger(path, deck_id)

    def recorded():
        return next((r for r in led.lines() if r.get("kind") == RAISE_KIND), None)

    def out(r):   # from and to: the cap before and after the raise (a line recorded before they were kept reads them from today's base)
        frm = float(r.get("from_usd", base_cap))
        return {"by": r["by"], "at": r["decided_at"], "usd": float(r["usd"]), "recorded_at": r.get("at"), "from_usd": round(frm, 2),
                "to_usd": round(float(r.get("to_usd", min(frm + float(r["usd"]), CAP_CEILING_USD))), 2)}
    got = recorded()
    if got is None and asked is None:
        return None
    if got is None and base_cap + asked["usd"] > CAP_CEILING_USD + 1e-9:
        return {"by": None, "at": None, "usd": 0.0, "asked": asked,
                "refused": f"Not raised: ${base_cap:.2f} plus ${asked['usd']:.2f} would pass this deck's ceiling of ${CAP_CEILING_USD:.2f}"}
    if got is None:
        with led.locked():
            got = recorded()   # another build of this deck may have recorded one meanwhile
            if got is None:
                led.append({"kind": RAISE_KIND, "by": asked["by"], "decided_at": asked["at"], "usd": asked["usd"],
                            "from_usd": round(base_cap, 2), "to_usd": round(min(base_cap + asked["usd"], CAP_CEILING_USD), 2)})
                got = recorded()
    res = out(got)
    if asked is not None and (asked["by"], asked["at"], asked["usd"]) != (res["by"], res["at"], res["usd"]):
        res.update(asked=asked, refused=f"Not raised again: this deck's one raise was already used (${res['usd']:.2f} by {res['by']} at {res['at']})")
    return res


def raise_offer(spent: float, cap: float, short: list, cap_raise: dict | None) -> dict | None:
    """The one raise a person may still make, ``{from_usd, to_usd}``: offered only when pictures stopped at the cap (places still without a
    picture and no new picture fits in what is left) and this deck has not used its raise. ``to_usd`` is the cap plus CAP_RAISE_MAX_USD, never
    past CAP_CEILING_USD. None otherwise."""
    if not short or fill_model(cap - spent) is not None or (cap_raise and float(cap_raise.get("usd") or 0) > 0):
        return None
    to = round(min(cap + CAP_RAISE_MAX_USD, CAP_CEILING_USD), 2)
    return {"from_usd": round(cap, 2), "to_usd": to} if to > cap + 0.005 else None


def raise_line(cap_raise: dict | None) -> str | None:
    """The recorded raise in words, for the cost card and Review: 'Picture limit raised once, from $2.00 to $3.00, by ann on 2026-12-05'.
    None when the deck has no raise that applies."""
    if not cap_raise or not float(cap_raise.get("usd") or 0) > 0 or not cap_raise.get("by"):
        return None
    who = str(cap_raise["by"]).removeprefix("human:")
    when = str(cap_raise.get("at") or "")[:10]
    return (f"Picture limit raised once, from ${float(cap_raise['from_usd']):.2f} to ${float(cap_raise['to_usd']):.2f}, by {who}"
            + (f" on {when}" if when else ""))


# ---------------------------------------------------------------------------------------------------------- the store

class Store:
    """``<root>/versions.json`` and ``<root>/versions/<sha256>.<ext>``: every slot's versions, by anchor key (the slide type and its stable
    reference, images.anchor_key), so a reorder cannot move a history to another slide; ``done`` lists the action ids already applied."""

    def __init__(self, root: Path):
        self.root = Path(root)
        self.path = self.root / STORE
        try:
            self.data = json.loads(self.path.read_text())
        except (OSError, ValueError):
            self.data = {}
        self.data.setdefault("version", 1)
        self.data.setdefault("slots", {})
        self.data.setdefault("done", [])
        self.messages: dict = {}   # this build's word per slot ref, for Review

    def entry(self, key: str) -> dict:
        return self.data["slots"].setdefault(key, {"versions": []})

    def get(self, key: str) -> dict | None:
        return self.data["slots"].get(key)

    def done(self, aid: str) -> bool:
        return aid in self.data["done"]

    def mark(self, aid: str) -> None:
        if aid not in self.data["done"]:
            self.data["done"].append(aid)

    def keep_file(self, src: Path, sha: str, ext: str) -> str:
        rel = f"versions/{sha}.{ext}"
        dst = self.root / rel
        if not dst.is_file():
            dst.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(src, dst)
        return rel

    def file(self, v: dict) -> Path:
        return self.root / v["file"]

    def save(self) -> None:
        self.root.mkdir(parents=True, exist_ok=True)
        tmp = self.path.with_suffix(".tmp")
        tmp.write_text(json.dumps(self.data, indent=1, ensure_ascii=False))
        os.replace(tmp, self.path)


def live(entry: dict | None) -> list:
    """The versions a person sees: not deleted, not discarded."""
    return [v for v in (entry or {}).get("versions") or [] if not v.get("deleted") and not v.get("discarded")]


def current(entry: dict | None) -> dict | None:
    """The version shown: the latest picked (ties: the higher version), never a proposal."""
    got = [v for v in live(entry) if v.get("picked_at") and not v.get("proposal")]
    return max(got, key=lambda v: (str(v["picked_at"]), int(v["version"]))) if got else None


def proposal(entry: dict | None) -> dict | None:
    got = [v for v in live(entry) if v.get("proposal")]
    return max(got, key=lambda v: int(v["version"])) if got else None


def pinned(entry: dict | None) -> dict | None:
    """The current version when a person picked it (Apply, a pick, a replace, Make final): it stays on the slot whatever the binding gives.
    A version the engine picked (the gap fill) yields to the binding's own picture on a later build."""
    v = current(entry)
    return v if v and v.get("picked_by") not in (None, "engine") else None


def _next_version(entry: dict) -> int:
    return max([0] + [int(v["version"]) for v in entry.get("versions") or []]) + 1


def _pick_time(entry: dict, at: str) -> str:
    """A pick time after every earlier pick (Production's pickTime): two picks in one second still order."""
    last = max([str(v.get("picked_at") or "") for v in entry.get("versions") or []] or [""])
    if at > last:
        return at
    return last + "+"


def add_version(store: Store, key: str, src: Path, rec: dict, *, kind: str, by: str, picked: bool, proposal_: bool = False, parent: int | None = None,
                **extra) -> dict:
    """A new version of slot ``key`` from the file ``src`` (``rec``: its asset record: sha256, mime, width, height, rights, guard?).
    Returns it. The same file already in the slot's live versions is not added twice (it is picked again when ``picked``)."""
    if kind not in KINDS:
        raise ControlError(f"unknown version kind {kind}")
    entry = store.entry(key)
    for v in live(entry):
        if v["sha256"] == rec["sha256"] and not v.get("proposal"):
            if picked:
                v.update(picked_at=_pick_time(entry, now()), picked_by=by)
            return v
    ext = {"image/png": "png", "image/jpeg": "jpg", "image/webp": "webp"}.get(rec.get("mime"), "png")
    v = {"version": _next_version(entry), "kind": kind, "asset": "img_" + rec["sha256"][:12], "sha256": rec["sha256"],
         "file": store.keep_file(Path(src), rec["sha256"], ext), "mime": rec.get("mime") or "image/png", "width": int(rec.get("width") or 1),
         "height": int(rec.get("height") or 1), "rights": rec.get("rights") or ("generated" if kind in ("generated", "edited") else "own"),
         "made_at": now(), "by": by, "edits": []}
    if parent is not None:
        v["parent"] = parent
    if rec.get("guard"):
        v["guard"] = rec["guard"]
    if rec.get("source"):
        v["source"] = rec["source"]
    if rec.get("made"):
        v["made"] = rec["made"]
    v.update({k: x for k, x in extra.items() if x not in (None, "", [])})
    if proposal_:
        v["proposal"] = True
    elif picked:
        v.update(picked_at=_pick_time(entry, now()), picked_by=by)
    entry["versions"].append(v)
    return v


# ---------------------------------------------------------------------------------------------------------- the deck's pictures

def slot_refs(deck: dict, territories=None) -> dict:
    """``{'<slide>.<slot>': anchor key}`` for every slot a slide takes or holds (the action's address and the store's key)."""
    anc = images.anchors(deck, territories)
    out = {}
    for sid in deck["order"]:
        s = deck["slides"][sid]
        names = [n for n, _ in images.slot_specs(s)] + list((s.get("slots") or {}).keys())
        for name in dict.fromkeys(names):
            out[f"{sid}.{name}"] = images.anchor_key(anc[sid], name)
    return out


def library(deck: dict, src_dirs=()) -> dict:
    """Every picture the deck holds this build, by asset id: ``{asset: {rec, path, from, kind, alt}}`` (Replace offers these; v1 is saved from
    here). ``path`` is the file on disk, found under ``src_dirs`` (the stages)."""
    out = {}
    assets = deck.get("assets") or {}
    for sid, name, im in images.image_slots(deck):
        aid = im.get("asset")
        rec = assets.get(aid)
        if not rec or aid in out or rec.get("rights") == "reference_only" or (im.get("from") or {}).get("kind") == "panel":   # a designed panel is no picture to offer
            continue
        path = next((Path(d) / rec["file"] for d in src_dirs if (Path(d) / rec["file"]).is_file()), None)
        if path is None:
            continue
        out[aid] = {"rec": rec, "path": path, "from": dict(im.get("from") or {}), "kind": im.get("kind") or "photo", "alt": im.get("alt"),
                    "slide": sid, "slot": name}
    return out


def _image(deck: dict, sid: str, slot: str) -> dict | None:
    v = ((deck["slides"].get(sid) or {}).get("slots") or {}).get(slot)
    return v.get("image") if isinstance(v, dict) and v.get("kind") == "image" else None


def _aspect(deck: dict, sid: str, slot: str) -> str:
    im = _image(deck, sid, slot)
    if im and im.get("aspect"):
        return im["aspect"]
    return dict(images.slot_specs(deck["slides"][sid])).get(slot) or "16:9"


def save_original(store: Store, key: str, deck: dict, sid: str, slot: str, lib: dict, by: str) -> dict | None:
    """Before a person's first action on a slot: the picture it shows becomes v1 (kind original for a Production, Brand Clan or uploaded
    picture; generated for one the deck made), picked, so Apply and Discard always have the old one to go back to. None when it shows none."""
    entry = store.entry(key)
    if live(entry):
        return current(entry)
    im = _image(deck, sid, slot)
    got = lib.get((im or {}).get("asset"))
    if not got:
        return None
    fk = got["from"].get("kind")
    kind = "generated" if fk == "generated" else "original"
    made = got["rec"].get("made") or {}
    return add_version(store, key, got["path"], got["rec"], kind=kind, by=by if fk != "generated" else "engine", picked=True,
                       **{"from": got["from"], "kind_hint": got["kind"], "alt": got["alt"], "model": made.get("model"),
                          "job_id": got["from"].get("key") if fk == "generated" else None, "prompt": (im or {}).get("prompt")})


# ---------------------------------------------------------------------------------------------------------- reading the actions

def action_id(ref: str, act: dict) -> str:
    keep = {k: act.get(k) for k in ("action", "at", "by", "version", "words", "mode", "source", "key")}
    return "pa_" + hashlib.sha256(json.dumps([ref, keep], sort_keys=True, ensure_ascii=False).encode()).hexdigest()[:12]


def pending(review: dict | None, refs: dict, store: Store) -> list:
    """The person's actions this build has not applied yet: ``[{id, ref, slide, slot, slot_key, action, by, at, ...}]``, one per slot (the latest
    the document holds). A malformed one is refused with its reason in ``store.messages``, never guessed at."""
    rp = (review or {}).get("pictures") if isinstance(review, dict) else None
    out = []
    for ref, a in (rp.items() if isinstance(rp, dict) else []):
        if not (isinstance(a, dict) and REF.match(str(ref))):
            continue
        raw = a.get("action")
        act = ALIASES.get(raw, raw) if isinstance(raw, str) else None   # a list or an object is no action (and must not fail the build)
        if act not in PAID + FREE:
            store.messages[ref] = f"'{str(raw)[:40]}' is not a picture action this engine knows"
            continue
        if not (str(a.get("by") or "").strip() and str(a.get("at") or "").strip()):
            store.messages[ref] = "A picture action needs who asked and when"
            continue
        by = a.get("by")
        if act in PAID and not (isinstance(by, str) and by.startswith("human:") and len(by) > 6):   # package 56: only a person spends, as a raise
            store.messages[ref] = "A picture that costs money is made only when a signed-in person asks for it: nothing was sent"
            continue
        a = {**a, "action": act}
        aid = action_id(ref, a)
        if store.done(aid):
            continue
        if ref not in refs:
            store.messages[ref] = "That slide or slot is not in this deck any more: nothing was changed"
            store.mark(aid)
            continue
        sid, _, slot = ref.partition(".")
        out.append({**a, "id": aid, "ref": ref, "slide": sid, "slot": slot, "slot_key": refs[ref]})
    return out


# ---------------------------------------------------------------------------------------------------------- the free actions

def _version(entry: dict, n) -> dict | None:
    try:
        n = int(str(n).lstrip("v"))
    except (TypeError, ValueError):
        return None
    return next((v for v in entry.get("versions") or [] if int(v["version"]) == n), None)


def apply_free(store: Store, acts: list, deck: dict, lib: dict, prod: dict | None = None, brand: dict | None = None, names=(),
               stages: Path | None = None) -> list:
    """Pick, Apply, Keep both, Discard, Delete, Replace and Remove: document writes, no cost. Each is applied once (its id is kept) and says
    what it did in ``store.messages``. ``prod``: production.json (Replace from Production by item key); ``brand``: the Brand Clan examples
    (images.brand_example_assets) for Replace from the Brand Clan. Returns the actions it applied."""
    done = []
    for a in acts:
        if a["action"] not in FREE:
            continue
        try:
            say = _free(store, a, store.entry(a["slot_key"]), deck, lib, prod, brand, names, stages)
        except ControlError as e:
            say = str(e)
        store.messages[a["ref"]] = say
        store.mark(a["id"])
        done.append(a)
    return done


def _free(store, a, entry, deck, lib, prod, brand, names, stages) -> str:
    act, by, at, key = a["action"], str(a["by"]), str(a["at"]), a["slot_key"]
    if act == "remove":
        save_original(store, key, deck, a["slide"], a["slot"], lib, by)
        entry["removed"] = {"by": by, "at": at}
        return "Removed. The slide uses its text layout; the versions are kept."
    if act == "replace":
        save_original(store, key, deck, a["slide"], a["slot"], lib, by)
        v = _replace(store, a, deck, lib, prod, brand, names, stages)
        entry.pop("removed", None)
        return f"Replaced with v{v['version']} ({WORDS[v['kind']]})."
    v = _version(entry, a.get("version"))
    if v is None or v.get("deleted") or v.get("discarded"):
        raise ControlError(f"There is no version {a.get('version')} of this picture to {act.replace('_', ' ')}")
    if act in ("pick", "apply"):
        if act == "apply" and not v.get("proposal"):
            raise ControlError(f"v{v['version']} is not waiting to be applied")
        v.pop("proposal", None)
        v.update(picked_at=_pick_time(entry, now()), picked_by=by)
        entry.pop("removed", None)
        return f"v{v['version']} is on the slide. The other versions are kept."
    if act == "keep_both":
        if not v.get("proposal"):
            raise ControlError(f"v{v['version']} is not waiting to be applied")
        v.pop("proposal", None)
        return f"Kept v{v['version']} beside the picture on the slide."
    if act == "discard":
        if not v.get("proposal"):
            raise ControlError(f"v{v['version']} is not a new picture waiting: pick another version, or delete it")
        v.pop("proposal", None)
        v["discarded"] = {"by": by, "at": at}
        return f"Discarded v{v['version']}. What it cost stays in the history."
    if act == "delete":
        if v["kind"] not in ("generated", "edited"):
            raise ControlError(f"Only a picture made here can be deleted; v{v['version']} is {WORDS[v['kind']].lower()}")
        was = current(entry)
        v["deleted"] = {"by": by, "at": at}
        if was is v:
            left = [x for x in live(entry) if not x.get("proposal")]
            if left:
                nxt = max(left, key=lambda x: (str(x.get("picked_at") or ""), int(x["version"])))
                nxt.update(picked_at=_pick_time(entry, now()), picked_by=by)
        return f"Deleted v{v['version']}. What it cost stays in the history."
    raise ControlError(f"'{act}' is not a free action")


def _replace(store, a, deck, lib, prod, brand, names, stages) -> dict:
    src, key = str(a.get("source") or ""), str(a.get("key") or "")
    aspect = _aspect(deck, a["slide"], a["slot"])
    by = str(a["by"])
    if src == "version":
        v = _version(store.entry(a["slot_key"]), key)
        if v is None or v.get("deleted") or v.get("discarded"):   # as pick and apply: a deleted or discarded version is not put back
            raise ControlError(f"There is no version {key} to put back")
        v.update(picked_at=_pick_time(store.entry(a["slot_key"]), now()), picked_by=by)
        v.pop("proposal", None)
        return v
    hit = None
    if src == "production" and prod and key in (prod.get("items") or {}):
        val, rec = images.production_slot(prod, key, aspect, names)
        if rec is None:
            raise ControlError("That Production picture waits for its rights: set them in Production first")
        path = next((p for p in _prod_paths(prod, key, lib, stages)), None)
        if path is None:
            raise ControlError("That Production picture is not on the engine: build again with it picked in Production")
        hit = (path, rec, val["image"])
    elif src == "brand" and brand:
        aid = next((x for x, (_, eid, _) in (brand.get("recs") or {}).items() if eid == key or x == key), None)
        if aid and stages and (Path(stages) / brand["recs"][aid][0]["file"]).is_file():
            rec, eid, _ = brand["recs"][aid]
            hit = (Path(stages) / rec["file"], rec, {"kind": "photo", "from": {"kind": "brand", **({"key": eid[:64]} if eid else {})}, "alt": images.BRAND_ALT})
    if hit is None:   # any picture the deck holds now, by asset id or by its source key (an upload, a Production or Brand Clan picture)
        got = lib.get(key) or next((g for g in lib.values() if g["from"].get("key") == key and (not src or g["from"].get("kind") == src)), None)
        if got:
            hit = (got["path"], got["rec"], {"kind": got["kind"], "from": got["from"], "alt": got["alt"]})
    if hit is None:   # a version another slot keeps (an earlier picture of the deck), by its asset id
        v = next((v for e in store.data["slots"].values() for v in live(e) if v["asset"] == key and store.file(v).is_file()), None)
        if v:
            hit = (store.file(v), {k: v[k] for k in ("sha256", "mime", "width", "height", "rights", "guard", "made", "source") if k in v},
                   {"kind": v.get("kind_hint"), "from": _from_of(v), "alt": v.get("alt")})
    if hit is None:
        raise ControlError("That picture is not one this deck holds: pick one from the list")
    path, rec, im = hit
    fk = (im.get("from") or {}).get("kind")
    kind = fk if fk in ("production", "brand", "upload") else ("generated" if fk == "generated" else "upload")
    return add_version(store, a["slot_key"], path, rec, kind=kind, by=by, picked=True, **{"from": im.get("from"), "kind_hint": im.get("kind"),
                                                                                      "alt": im.get("alt")})


def _prod_paths(prod: dict, key: str, lib: dict, stages: Path | None):
    it = (prod.get("items") or {}).get(key) or {}
    for g in lib.values():
        if g["rec"].get("sha256") == it.get("sha256"):
            yield g["path"]
    if stages and it.get("file") and (Path(stages) / it["file"]).is_file():
        yield Path(stages) / it["file"]


# ---------------------------------------------------------------------------------------------------------- putting versions on the deck

def _asset_rec(v: dict) -> dict:
    rec = {"sha256": v["sha256"], "file": f"assets/{v['sha256']}.{Path(v['file']).suffix.lstrip('.')}", "mime": v["mime"], "width": v["width"],
           "height": v["height"], "rights": v["rights"]}
    g = v.get("guard")
    if isinstance(g, dict):
        rec["guard"] = {k: g[k] for k in ("checked", "by", "flagged", "found", "reason") if k in g}
        rec["guard"].setdefault("by", "ollama:unrecorded" if g.get("checked") else "not checked")
    made = dict(v.get("made") or {})
    if v.get("model"):
        made.update(provider="runway", model=v["model"])
    if v.get("credits") is not None:
        made["credits"] = v["credits"]
    if made:
        rec["made"] = {k: x for k, x in made.items() if k in ("provider", "model", "task", "at", "credits", "usd") and x not in (None, "")}
    if v.get("source") and v["kind"] in ("production", "original") and (v.get("from") or {}).get("kind") == "production":
        rec["source"] = v["source"]
    return rec


def _from_of(v: dict) -> dict:
    if v["kind"] == "original" or v["kind"] in ("production", "brand", "upload"):
        f = dict(v.get("from") or {})
        if f.get("kind") in ("production", "brand", "upload", "territory_frame", "generated"):
            return {k: x for k, x in f.items() if k in ("kind", "key", "run")}
        return {"kind": FROM_KIND.get(v["kind"], "upload")}
    return {"kind": "generated", "key": str(v.get("job_id") or v["asset"])}


def place(deck: dict, store: Store, refs: dict, stages: Path) -> int:
    """Put each slot's person-picked version on it (copying its file into ``<stages>/assets`` for the renderers) and empty each slot a person
    removed, with its reason and the ``removed`` mark that keeps every later fill and the gap fill off it. Returns how many slots changed."""
    n = 0
    for ref, key in refs.items():
        entry = store.get(key)
        if not entry:
            continue
        sid, _, slot = ref.partition(".")
        s = deck["slides"][sid]
        aspect = _aspect(deck, sid, slot)
        old = _image(deck, sid, slot) or {}
        if entry.get("removed"):
            s.setdefault("slots", {})[slot] = {"kind": "image", "image": {"kind": old.get("kind") if old.get("kind") in ("photo", "illustration", "frame") else "photo",
                                                                           "status": "empty", "aspect": aspect, "basis": "creative", "reason": REMOVED_REASON[:images.REASON_MAX],
                                                                           "removed": dict(entry["removed"])}}
            n += 1
            continue
        v = pinned(entry)
        if v is None or old.get("asset") == v["asset"]:
            continue
        src = store.file(v)
        if not src.is_file():
            continue
        rec = _asset_rec(v)
        dst = Path(stages) / rec["file"]
        dst.parent.mkdir(parents=True, exist_ok=True)
        if not dst.is_file():
            shutil.copyfile(src, dst)
        images.register_assets(deck, {v["asset"]: rec})
        g = v.get("guard") or {}
        im = {"kind": v.get("kind_hint") if v.get("kind_hint") in ("photo", "illustration", "frame") else "photo",
              "status": "flagged" if g.get("flagged") else "made", "aspect": aspect, "basis": "creative", "asset": v["asset"], "from": _from_of(v),
              "alt": str(v.get("alt") or old.get("alt") or "An illustrative picture")[:140]}
        if g.get("flagged") and g.get("reason"):
            im["reason"] = str(g["reason"])[:images.REASON_MAX]
        if v.get("prompt") and len(v["prompt"]) <= images.PROMPT_MAX:
            im["prompt"] = v["prompt"]
        for k in ("focal", "text_zone", "scrim"):
            if old.get(k) and old.get("asset") == v["asset"]:
                im[k] = old[k]
        s.setdefault("slots", {})[slot] = {"kind": "image", "image": im}
        n += 1
    return n


def settle(deck: dict, store: Store, refs: dict, lib: dict) -> None:
    """After every binding: a gap-fill picture the engine placed becomes its slot's version (picked by the engine), and each slot with a
    history carries the compact copy deck.json keeps (``image.versions``). Saves the store."""
    for ref, key in refs.items():
        sid, _, slot = ref.partition(".")
        im = _image(deck, sid, slot)
        if not im:
            continue
        entry = store.get(key)
        got = lib.get(im.get("asset"))
        if got and (im.get("from") or {}).get("kind") == "generated" and not pinned(entry):
            cur = current(entry)
            if not cur or cur["asset"] != im["asset"]:
                made = got["rec"].get("made") or {}
                add_version(store, key, got["path"], got["rec"], kind="generated", by="engine", picked=True,
                            **{"from": got["from"], "kind_hint": got["kind"], "alt": got["alt"], "model": made.get("model"),
                               "job_id": got["from"].get("key"), "prompt": im.get("prompt"), "credits": made.get("credits")})
                entry = store.get(key)
        if entry and live(entry):
            im["versions"] = [{k: x for k, x in (("version", int(v["version"])), ("kind", v["kind"]), ("asset", v["asset"]), ("parent", v.get("parent")),
                                                 ("job_id", v.get("job_id")), ("model", v.get("model")), ("edits", v.get("edits") or None),
                                                 ("picked_at", v.get("picked_at")), ("proposal", True if v.get("proposal") else None)) if x is not None}
                              for v in live(entry)][-64:]   # the schema's cap; the store keeps every one
    store.save()


def has_final(deck: dict) -> bool:
    """Whether a slot shows a picture made final (an upscale): the line then stops calling the made pictures drafts."""
    for _, _, im in images.image_slots(deck):
        cur = next((v for v in im.get("versions") or [] if v.get("asset") == im.get("asset") and not v.get("proposal")), None)
        if cur and any(e.get("op") == "upscale" for e in cur.get("edits") or []):
            return True
    return False


# ---------------------------------------------------------------------------------------------------------- the enough-pictures check

def wanted(deck: dict, pictures: str = "creative_cover", only=None, generate: str = "all") -> list:
    """The presented slots that want a picture: ``[(slide id, slot)]`` in order. The picture-taking types (WANT_TYPES; the cover only with
    creative_cover, nothing with none), narrowed by a recipe's picture types (``only``) and, for MADE_ONLY_TYPES, by its ``generate``
    policy; a slot a person removed is not wanted."""
    if pictures == "none":
        return []
    types = tuple(t for t in WANT_TYPES if (t != "title" or pictures == "creative_cover") and (only is None or t in only or t in images.FILL_TYPES)
                  and (t not in MADE_ONLY_TYPES or generate == "all"))
    out = []
    for sid in images.presented(deck):
        s = deck["slides"][sid]
        if spec.picture_of(s)[0] not in types:
            continue
        for name, _ in images.slot_specs(s):
            if name != "picture":
                continue
            im = _image(deck, sid, name)
            if im and im.get("removed"):
                continue
            out.append((sid, name))
    return out


#: Package 49: the reason an empty picture slot carries when its slide has no room for a picture (imagegen.hold_no_room). The deck schema has
#: no field for it, so the reason's opening words are the mark: such a slot is never planned or paid for, and the line names it.
NO_ROOM = "No room for a picture on this slide"
NO_ROOM_REASON = NO_ROOM + ": the words fill it beside any picture, even with points in the notes, so it is set as {lid} and no picture was made or paid for"


def no_room(im: dict | None) -> bool:
    """True for an empty slot held back because its slide cannot show a picture (package 49)."""
    return bool(im) and im.get("status") == "empty" and not im.get("removed") and str(im.get("reason") or "").startswith(NO_ROOM)


def _shown(deck: dict, im: dict | None) -> bool:
    return bool(im and im.get("asset") and im.get("status") in ("made", "flagged", "approved") and im["asset"] in (deck.get("assets") or {}))


#: Which slot keeps a picture two slots share (the lower number keeps it; the other is the repeat): the cover and the idea keep their own
#: picture, an execution next, a spare-filled audience or real question gives way first (Lúnasa 2026-12-01: the audience's reused still
#: made the idea look like the repeat, so the fill briefed one slot and the report named another).
KEEP_ORDER = {"title": 0, "idea": 1, "execution": 2, "audience": 3, "insight": 4, "real_question": 5}


def check(deck: dict, pictures: str = "creative_cover", only=None, generate: str = "all") -> dict:
    """The deterministic count (no model): ``{wanted, distinct, repeats, short, by_source}``. A picture appears at most once outside the
    execution slides and never on two presented slides in a row. When two slots share one, the slot that matters more keeps it
    (KEEP_ORDER: cover, idea, execution, then audience and real question; the earlier among equals) and the other is the repeat.
    ``short``: the wanted slots with no picture and the repeats, as ``<slide>.<slot>``, in slide order."""
    want = wanted(deck, pictures, only, generate)
    assets = deck.get("assets") or {}
    order = {sid: i for i, sid in enumerate(images.presented(deck))}
    rows = []   # (ref, sid, ident or None, type)
    for sid, slot in want:
        im = _image(deck, sid, slot)
        t = spec.picture_of(deck["slides"][sid])[0]
        rows.append((f"{sid}.{slot}", sid, assets[im["asset"]]["sha256"] if _shown(deck, im) else None, t))
    rank = {r[0]: (KEEP_ORDER.get(r[3], 9), order.get(r[1], 0)) for r in rows}
    keeper = {}
    for ref, sid, ident, t in rows:
        if ident and t != "execution" and (ident not in keeper or rank[ref] < rank[keeper[ident]]):
            keeper[ident] = ref
    rep = {ref for ref, sid, ident, t in rows if ident and t != "execution" and keeper[ident] != ref}
    held = [r for r in rows if r[2]]
    for x in held:   # never on two presented slides in a row: the one that matters less gives way
        for y in held:
            if x[2] == y[2] and order.get(y[1], -9) - order.get(x[1], -9) == 1 and x[0] not in rep and y[0] not in rep:
                rep.add(max(x[0], y[0], key=lambda r: rank[r]))
    repeats = [r[0] for r in rows if r[0] in rep]
    roomless = [r[0] for r in rows if not r[2] and no_room(_image(deck, r[1], r[0].split(".")[1]))]   # package 49: said apart, never refilled
    short = [r[0] for r in rows if (not r[2] or r[0] in rep) and r[0] not in roomless]
    by_source = {}
    for ref, sid, ident, t in rows:
        if ident and ref not in rep:
            k = ((_image(deck, sid, ref.split(".")[1]) or {}).get("from") or {}).get("kind") or "upload"
            by_source[k] = by_source.get(k, 0) + 1
    out = {"wanted": len(want), "distinct": len({r[2] for r in rows if r[2]}), "repeats": repeats, "short": short, "by_source": by_source}
    if roomless:
        out["no_room"] = roomless
    flagged = [r[0] for r in rows if r[2] and r[0] not in rep and (_image(deck, r[1], r[0].split(".")[1]) or {}).get("status") == "flagged"]
    if flagged:   # G4 UAT: made, but the guard flagged it, so the files leave it out: said in the line, never counted as shown
        out["flagged"] = flagged
    return out


def release_repeats(deck: dict, refs: list, store: Store, slot_keys: dict) -> dict:
    """With the gap fill on and money under the cap: empty each repeated Production or Brand Clan picture a person did not pin, so a new picture
    is made for it. Returns ``{ref: the image it held}`` for restore_released."""
    out = {}
    for ref in refs:
        sid, _, slot = ref.partition(".")
        im = _image(deck, sid, slot)
        if not im or (im.get("from") or {}).get("kind") not in ("production", "brand") or pinned(store.get(slot_keys.get(ref, ""))):
            continue
        out[ref] = im
        deck["slides"][sid]["slots"][slot] = {"kind": "image", "image": {"kind": "photo", "status": "empty", "aspect": im["aspect"], "basis": "creative",
                                                                         "reason": "The same picture is on another slide: a new one is made here"}}
    return out


def restore_released(deck: dict, held: dict) -> list:
    """A released slot the gap fill did not fill (capped out, refused, failed) gets its repeated picture back: a repeat before an empty slot."""
    back = []
    for ref, im in held.items():
        sid, _, slot = ref.partition(".")
        cur = _image(deck, sid, slot)
        if cur is None or (cur.get("status") == "empty" and not cur.get("removed")):
            deck["slides"][sid].setdefault("slots", {})[slot] = {"kind": "image", "image": im}
            back.append(ref)
    return back


def ensure_slots(deck: dict, refs: list) -> int:
    """An empty picture slot for each short slot a slide takes but has none of yet (an audience or real question Production left alone), so
    the gap fill can plan it."""
    n = 0
    for ref in refs:
        sid, _, slot = ref.partition(".")
        s = deck["slides"][sid]
        if slot in (s.get("slots") or {}):
            continue
        aspect = dict(images.slot_specs(s)).get(slot)
        if not aspect:
            continue
        s.setdefault("slots", {})[slot] = {"kind": "image", "image": {"kind": "photo", "status": "empty", "aspect": aspect, "basis": "creative",
                                                                      "reason": "no picture yet: the deck makes one when it is short"}}
        n += 1
    return n


def _where(ref: str) -> str:
    """'s08.picture' as people read it: 'slide 8' (the picture slot named only when it is not the slide's one picture)."""
    sid, _, slot = str(ref).partition(".")
    m = re.fullmatch(r"s0*(\d+)", sid)
    return (f"slide {m.group(1)}" if m else sid) + (f" {slot.replace('_', ' ')}" if slot and slot != "picture" else "")


def line(chk: dict, spent: float, cap: float, auto: bool, drafts: bool = True, why: dict | None = None) -> str:
    """The one line Review shows: 'Pictures: 6 places, 2 from Production, 4 made (drafts)'. ``why``: per held or missing picture, its
    reason (content moderation, refused by the check, not made), said after the count. Never a cost (owner rule: spend is for the logs;
    ``spent`` and ``cap`` are kept in the signature for the callers that record them)."""
    parts = [f"{chk['wanted']} place{'s' if chk['wanted'] != 1 else ''}"]
    src = chk.get("by_source") or {}
    for k, w in (("production", "from Production"), ("brand", "from the Brand Clan"), ("territory_frame", "from Ideation"), ("upload", "yours")):
        if src.get(k):
            parts.append(f"{src[k]} {w}")
    if src.get("generated"):   # owner rule (UAT 2026-12-10): no running cost on the finished page; the spend stays in the log and report
        parts.append(f"{src['generated']} made" + (" (drafts)" if drafts else ""))
    if src.get("panel"):   # package 47: a slot no picture could fill holds a designed panel, said as one
        parts.append(f"{src['panel']} replaced by a designed panel")
    flagged = chk.get("flagged") or []
    if flagged:   # G4 UAT: a made picture the guard flagged is not shown: the line says which, so it matches what the slides and the log show
        parts.append(f"{len(flagged)} of {'them' if len(flagged) > 1 else 'those'} flagged by the picture check and left out until you check "
                     f"{'them' if len(flagged) > 1 else 'it'} ({', '.join(_where(r) for r in flagged)})")
    roomless = len(chk.get("no_room") or [])
    if roomless:   # package 49: a slide that cannot show a picture gets none made, and the line says so
        parts.append(f"{roomless} left without one: no room beside the words, so none was made")
    why = why or {}
    gap = len(chk.get("short") or [])
    if gap:
        said = [f"{_where(r)}: {why[r]}" for r in chk.get("short") or [] if why.get(r)]
        parts.append(f"{gap} still without a picture" + (f" ({'; '.join(said)})" if said else "" if auto else " (making pictures is off)"))
    held = [r for r in why if r not in (chk.get("short") or []) and str(why[r]).startswith("held")]
    if held:
        parts.append(f"{len(held)} held by the picture check ({'; '.join(f'{_where(r)}: {why[r]}' for r in held)})")
    return "Pictures: " + ", ".join(parts)


# ---------------------------------------------------------------------------------------------------------- what Review reads

def thumb(path: Path, width: int = THUMB_W) -> str | None:
    """A small JPEG of a picture as a data URI (Review's version strip), or None when it cannot be read."""
    try:
        from PIL import Image   # noqa: PLC0415
        with Image.open(path) as im:
            im = im.convert("RGB")
            h = max(1, round(im.height * width / max(1, im.width)))
            im = im.resize((width, h))
            buf = io.BytesIO()
            im.save(buf, "JPEG", quality=72)
        return "data:image/jpeg;base64," + base64.b64encode(buf.getvalue()).decode()
    except Exception:   # noqa: BLE001 (a thumbnail is never worth a failed build)
        return None


def pictures_view(deck: dict, store: Store, refs: dict, lib: dict, chk: dict, *, spent: float, cap: float, auto: bool, on: bool,
                  refs_count: int = 0, stopped: str | None = None) -> dict:
    """``pictures.json``: what Review's picture panel reads. Per picture slot of a presented slide: its versions with thumbnails (the current
    marked), the proposal waiting for Apply / Keep both / Discard, the last word on an action, and which actions it may take; the deck's
    library for Replace; the models for the send tray; the one line. No price on any action."""
    slots = {}
    shown = set(images.presented(deck))
    for ref, key in refs.items():
        sid, _, slot = ref.partition(".")
        if sid not in shown or not slot.startswith("picture"):
            continue
        im = _image(deck, sid, slot)
        entry = store.get(key)
        if im is None and not entry:
            continue
        cur = current(entry)
        vs = []
        for v in live(entry):
            vs.append({"version": int(v["version"]), "kind": v["kind"], "label": f"v{v['version']} · {WORDS[v['kind']]}", "current": v is cur,
                       "proposal": bool(v.get("proposal")), "can_delete": v["kind"] in ("generated", "edited") and v is not cur and not v.get("proposal"),
                       "words": next((e.get("params", {}).get("words") for e in v.get("edits") or [] if e.get("op") == "change"), None),
                       "model": LABELS.get(v.get("model") or "", v.get("model")), "thumb": thumb(store.file(v))})
        holds = _shown(deck, im)
        panel = (im or {}).get("from", {}).get("kind") == "panel"   # package 47: a designed panel: no picture to try again, change or make final
        made_here = (cur or {}).get("kind") in ("generated", "edited") or (not cur and (im or {}).get("from", {}).get("kind") == "generated")
        can = {"try_again": on and holds and not panel and bool((cur or {}).get("prompt") or (im or {}).get("prompt")),
               "change": on and holds and not panel, "final": on and holds and made_here and not panel, "replace": True, "remove": holds,
               }
        prop = proposal(entry)
        slots[ref] = {"slide": sid, "slot": slot, "type": spec.picture_of(deck["slides"][sid])[0], "holds": holds,
                      "removed": bool((entry or {}).get("removed") or (im or {}).get("removed")), "current": int(cur["version"]) if cur else None,
                      "thumb": None if cur or not holds else (thumb(lib[im["asset"]]["path"]) if im.get("asset") in lib else None),
                      "versions": vs, "proposal": int(prop["version"]) if prop else None, "can": can, "message": store.messages.get(ref) or ((im or {}).get("reason") if panel or no_room(im) else None) or
                      (FLAGGED_MESSAGE if (im or {}).get("status") == "flagged" else None),
                      "label": spec.CHECK_PICTURE if (im or {}).get("status") == "flagged" else (spec.PICTURE_LABEL if (im or {}).get("from", {}).get("kind") == "generated" and (im or {}).get("status") != "approved" else None)}
    lib_rows = []
    for aid, g in lib.items():
        fk = g["from"].get("kind")
        lib_rows.append({"source": fk if fk in ("production", "brand", "upload", "generated") else "upload", "key": aid,
                         "label": {"production": "Production", "brand": "Brand Clan", "generated": "Made here", "territory_frame": "Ideation"}.get(fk, "Yours"),
                         "on": f"{g['slide']}.{g['slot']}", "thumb": thumb(g["path"])})
    g = OPS["generate"]
    return {"version": 1, "line": line(chk, spent, cap, auto), "spent_usd": round(spent, 2), "cap_usd": round(cap, 2), "auto": auto, "on": on,
            "stopped": stopped, "short": chk.get("short") or [], "refs": refs_count,
            "models": {"try_again": f"{LABELS[g['model']]} on Runway", "change": f"{LABELS[OPS['frame_edit']['model']]} on Runway",
                       "final": f"{LABELS[OPS['upscale']['model']]} on Runway"},
            "slots": slots, "library": lib_rows}


def write_view(out_dir: Path, view: dict) -> Path:
    p = Path(out_dir) / VIEW
    p.write_text(json.dumps(view, ensure_ascii=False))
    return p


# ---------------------------------------------------------------------------------------------------------- brand words

_NAMED = {"black": (20, 20, 20), "white": (245, 245, 245), "grey": (128, 128, 128), "cream": (240, 228, 200), "red": (200, 40, 40),
          "orange": (235, 130, 30), "yellow": (240, 210, 50), "green": (50, 150, 70), "deep green": (20, 80, 50), "teal": (30, 140, 140),
          "blue": (40, 100, 200), "navy": (20, 35, 90), "purple": (120, 60, 160), "pink": (230, 120, 170), "brown": (120, 75, 40)}


def colour_word(hexv: str) -> str | None:
    try:
        r, g, b = (int(str(hexv).lstrip("#")[i:i + 2], 16) for i in (0, 2, 4))
    except ValueError:
        return None
    return min(_NAMED, key=lambda n: sum((a - c) ** 2 for a, c in zip((r, g, b), _NAMED[n])))


def palette_line(tokens: dict | None) -> str:
    """The Brand Clan palette as plain colour words, for accents only (no hex, no digit): 'Accents in deep green and orange.' '' with none."""
    cols = (tokens or {}).get("colours") or {}
    words = list(dict.fromkeys(w for w in (colour_word(cols.get(k) or "") for k in ("accent", "accent_ink", "panel")) if w and w not in ("white", "black", "grey")))[:2]
    return f"Accents in {' and '.join(words)}." if words else ""
