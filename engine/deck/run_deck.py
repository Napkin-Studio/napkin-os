"""napkin-deck: build a pitch deck from a prompt, documents, a brief, research, or any mix (ADR 0028).

    python3 -m deck.run_deck [--brief brief_object.json] [--research X.clan] [--prompt-text T | --prompt-file F] \
        [--doc KEY=PATH ...] --stages DIR \
        --client "Lumen Water" --project "National awareness campaign" --out DIR [--master agency.potx]

At least one of a prompt (``--prompt-text`` or ``--prompt-file``), a document (``--doc``), a brief or
research must be given; the run refuses otherwise. ``--answers FILE`` is the person's answers to the
intake questions (``{qid: {text|option_id, at, skipped?}}``).

``--stages DIR`` holds the recorded stage outputs (a0_intake.json, a_requirements.json, doc_facts.json,
b_storyline.json, c_territories.json, d_idea.json, fit.json). With ``--live`` the missing ones are produced
by the model stages (stages.py) and written there first; without it the run makes no model call.
Every run writes deck.json, validation.json, report.json (time, tokens and cost per stage,
slide count, coverage), deck.pptx, deck.pdf, slide PNGs and deck.html (the animated web deck).
``--kind agency|investor|tender|credentials`` picks the deck type (a profile, profiles/<id>.yaml: tender is profile
tender_response); without it the person's answer to the question q_deck_type decides, and a skipped or missing answer
means agency_pitch, recorded in ``meta.built_from.profile``. ``--format full`` keeps every slide in the story (default ``pitch``: at most 18 presented, then an
appendix); ``--audience client`` renders for the room (agency notes dropped, leaks fail the gate);
``--animate auto|click`` adds native PowerPoint animations; ``--hyperframes`` also writes a
HyperFrames slideshow project (``--builds`` for one click per block).
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path

from . import picture_controls as pc
from . import assemble, export_clean, from_production, from_territory, imagegen, images, inputs, intake, look, profiles, qa_render, render_hyperframes, render_pptx, render_web, repair, spec, validate
from . import theme as themes
from . import issues as issues_mod
from . import lean_cap
from . import runlog

#: Stage a0 (intake) comes first: it fills the brief fields the brief does not supply.
STAGE_FILES = {"a0": "a0_intake.json", "a": "a_requirements.json", "b": "b_storyline.json", "c": "c_territories.json", "d": "d_idea.json"}
#: An investor deck's story is one stage.
INVESTOR_STAGE_FILES = {"a0": "a0_intake.json", "i": "i_investor.json"}
#: Where ``--until`` may stop: after a stage, or after ``deck`` (the deck assembled and validated, before any file is rendered).
UNTIL_CHOICES = ("a0", "a", "b", "c", "d", "i", "deck")


#: Test seams for the repair loop's rounds (None: the real renderer, converter and QA). ``render_seam(deck, folder, findings)`` returns
#: ``{pptx, pic_findings, placed}``, ``pdf_seam(pptx, folder)`` a PDF path or None, ``qa_seam(pptx, pdf, folder, findings)`` a qa dict.
render_seam = pdf_seam = qa_seam = None


def _close(a, rep: dict, t0: float) -> dict:
    """Price the stages, total the cost and write report.json: the end of a run, whole or stopped at ``--until``."""
    rep["wall_secs"] = round(time.time() - t0, 1)
    rep["stages"] = {k: _price_stage(v or {}) for k, v in rep["stages"].items()}   # the CLI transport reports tokens, not dollars
    rep["usd_total"] = round(sum((v or {}).get("usd", 0) or 0 for v in rep["stages"].values()), 4)
    if any(v.get("usd_estimated") for v in rep["stages"].values()):
        rep["usd_basis"] = spec.USD_BASIS
    (a.out / "report.json").write_text(json.dumps(rep, indent=1, ensure_ascii=False))
    return rep


#: The checks that hold back a client file (owner decision 3, 2026-12-05): only an unsourced number. Every other error is a needs-you item
#: (meta.needs_you) on a file that is written.
GATE_CHECKS = ("numbers_trace", "numbers_uncited", "unverified_fig")
#: A client build whose number checks fail writes nothing (``_withheld``). The suite sets this False (tests/conftest.py): many tests read the files of a client
#: render of the invented fixtures, which carry unresolved placeholders and so always fail the gate. tests/test_design_fixes.py sets it back to True.
WITHHOLD_FAILING_CLIENT = True


def _withheld(a, rep: dict, deck: dict, findings: list, t0: float) -> dict:
    """A client build whose checks fail: no deck.pptx, deck.html, PDF or PNG is written (and none an earlier build left stays), and report.json says why.
    A client slide never carries a check id; the person reads the reason here and in validation.json. A review render keeps its marks."""
    bad = [f for f in findings if f["level"] == "error"]
    for name in ("deck.pptx", "deck.html", "deck.pdf", "layouts.json"):
        (a.out / name).unlink(missing_ok=True)
    images.wipe_outputs(a.out)
    checks = sorted({f["check"] for f in bad})
    rep["withheld"] = {"reason": f"withheld: the client file was not written because {len(bad)} check{'s' if len(bad) != 1 else ''} failed ({', '.join(checks)}); "
                                 "fix them, or build the review file to see them", "errors": len(bad), "checks": checks,
                       "slides": sorted({f["slide"] for f in bad if f.get("slide")})}
    rep["slides"] = len(deck["order"])
    rep["slides_by_status"] = {s: sum(1 for x in deck["slides"].values() if x["status"] == s) for s in ("from_source", "drafted", "needs_human")}
    _close(a, rep, t0)
    print(json.dumps({"withheld": rep["withheld"], "slides": rep["slides"], "wall_secs": rep["wall_secs"]}, indent=1))
    return rep


#: Package 54: what report.client_copy says when the client copy is held back by the number checks (owner decision 3).
CLIENT_COPY_HELD = "The client copy was not written: a number on a slide has no source. Fix it on Review, then build again."


def held_from_client(deck: dict) -> list[str]:
    """Package 54: the pictures a review render draws that a client render leaves out (not approved for their own asset), every slide
    counted (the PowerPoint carries the appendix too): ``["<slide>.<slot>", ...]``. A designed panel is no picture and is never held."""
    client = images.drawn(deck, "client")
    return sorted(f"{s}.{n}" for (s, n), im in images.drawn(deck, "review").items() if (s, n) not in client and not images.is_panel(im))


def _client_copy(a, inp, deck: dict, findings: list, sources: dict) -> dict:
    """Package 54 (owner, 2026-12-06): a review build keeps showing every draft picture (Review and Present approve them in place), and
    beside it writes the client copy into ``--client-copy``: the same finished deck (after the plan and any repair round) drawn for the client,
    approved pictures only and designed panels always (images.drawn). Only the client's pictures are derived into it; no original is copied.
    With nothing held back the review files are the client's too, so no copy is written (``same``). A number with no source holds it back,
    as a client build is (``withheld``). A PDF that cannot be made leaves the copy without one; the review build never fails for it."""
    dst = Path(a.client_copy)
    shutil.rmtree(dst, ignore_errors=True)   # never a copy an earlier build left
    held = held_from_client(deck)
    if not held:
        return {"same": True, "held": 0, "files": []}
    if WITHHOLD_FAILING_CLIENT and any(f["level"] == "error" and f["check"] in GATE_CHECKS for f in findings):
        return {"same": False, "held": len(held), "files": [], "withheld": CLIENT_COPY_HELD}
    import copy as _copy   # noqa: PLC0415
    cdeck = _copy.deepcopy(deck)
    cdeck["meta"]["audience"] = "client"
    dst.mkdir(parents=True, exist_ok=True)
    pics = images.copy_assets(cdeck, dst, "client", [a.stages], sources) if images.drawn(cdeck, "client") else None
    placed, icons = set(), {}
    pptx = render_pptx.render(cdeck, inp, dst / "deck.pptx", a.master, list(findings), animate=a.animate or spec.pptx_animate() or False, layouts_out=dst / "layouts.json",
                              pictures=pics, picture_findings=[], placed=placed, notes=not a.no_notes, no_plan=a.no_layout_plan, icons=icons,
                              clean=a.clean_export, protect=_protect_boxes(a, cdeck) if themes.size_of(cdeck) != spec.SIZE_DEFAULT else None,
                              assets_dir=a.out)   # the client's logo, read from the run folder (drawn into the file, never copied as an original)
    render_web.render(cdeck, inp, dst / "deck.html", findings, pictures=pics, placed=placed if pics else None, look=not a.no_layout_plan, icons=icons,
                      clean=a.clean_export)
    out = {"same": False, "held": len(held), "slots": held}
    if not web_render():
        try:
            to_pdf(pptx, dst)
        except (subprocess.SubprocessError, RuntimeError, OSError) as e:
            out["pdf_failed"] = f"{type(e).__name__}: {e}"[:200]
    out["files"] = [n for n in ("deck.html", "deck.pptx", "deck.pdf") if (dst / n).is_file()]
    return out


def _stopped(a, rep: dict, t0: float, at: str) -> dict:
    """A run stopped by ``--until``: nothing past ``at`` ran or was written. The stage outputs are in --stages, so a later run carries on from them."""
    rep["until"] = at
    _close(a, rep, t0)
    print(json.dumps({"until": at, "usd_total": rep["usd_total"], "wall_secs": rep["wall_secs"]}, indent=1))
    return rep


class RenderFailed(RuntimeError):
    """The PDF or the page pictures could not be made. deck.json, deck.html, deck.pptx and every stage file are kept, report.json says what
    is missing, and building again redoes the files from the recorded stages with no model call (package 03)."""


#: What the person reads when the render step fails (the server shows it as the run's error).
RENDER_FAILED = ("The deck is built and saved, but the {what} could not be made. Try again: it redoes only the files, from the finished "
                 "steps, with no new writing and no new cost.")


def _render_failed(a, rep: dict, deck: dict, t0: float, e: BaseException):
    """Record a failed PDF / page-picture step in report.json, keep everything already written, and raise RenderFailed."""
    missing = (["deck.pdf"] if not (a.out / "deck.pdf").exists() else []) + ["png"]
    kept = [n for n in ("deck.json", "deck.html", "deck.pptx", "deck.pdf") if (a.out / n).exists()]
    rep["render_failed"] = {"missing": missing, "kept": kept, "error": f"{type(e).__name__}: {e}"[:300], "retry": "render only, no model call"}
    rep["slides"] = len(deck["order"])
    rep["slides_by_status"] = {s: sum(1 for x in deck["slides"].values() if x["status"] == s) for s in ("from_source", "drafted", "needs_human")}
    _close(a, rep, t0)
    raise RenderFailed(RENDER_FAILED.format(what="PDF and the page pictures" if "deck.pdf" in missing else "page pictures")) from e


def _soffice() -> str:
    """The LibreOffice binary on this machine (Linux VM or macOS app)."""
    for c in ("soffice", "/Applications/LibreOffice.app/Contents/MacOS/soffice"):
        if shutil.which(c) or Path(c).exists():
            return c
    raise RuntimeError("LibreOffice not found: the PDF cannot be made")


FONTS_DIR = Path(__file__).resolve().parent / "fonts"
#: The vendored STATIC faces' PostScript names, by the family the pptx names (deck/fonts/*/static). A LOOK_V3 PDF must embed these and only
#: these for its Archivo and Source Sans 3 text: a substitute (Arial, Carlito, Liberation) means the fonts were not found, and any other
#: Archivo / SourceSans3 name (ArchivoRoman-*, SourceSans3-Roman, SourceSans3-ExtraLight, Archivo-SemiBold) is a variable font's instance,
#: the hairline-weight bug of phase 12.
STATIC_FACES = {"Archivo": frozenset({"Archivo-Regular", "Archivo-Bold", "Archivo-Italic", "Archivo-BoldItalic"}),
                "Source Sans 3": frozenset({"SourceSans3-Regular", "SourceSans3-Bold", "SourceSans3-It", "SourceSans3-BoldIt"})}
_PS_PREFIX = {"Archivo": "Archivo", "Source Sans 3": "SourceSans3"}
FONT_FIX = ("install the deck's static fonts once with scripts/install-deck-fonts.sh (it copies engine/deck/fonts/*/static/*.ttf into your "
            "user font folder), and remove any variable Archivo or Source Sans 3 (a file named with [wght]) from your font folders")


class FontsNotEmbedded(Exception):
    """A LOOK_V3 PDF set in a substitute or a variable instance instead of the vendored static faces. Not a RuntimeError on purpose: a caller
    that treats a failed conversion as "no PDF this round" must not swallow it; the build stops and says how to fix the machine."""


def _load_vendored_fonts(profile: str) -> dict:
    """Point LibreOffice at the vendored OFL fonts' STATIC faces (deck/fonts/*/static), never the variable files: LibreOffice and PowerPoint
    draw a variable font at its default instance, and Source Sans 3's default is ExtraLight (wght 200), a faint hairline.

    LibreOffice does not reliably read a private profile's ``user/fonts`` (7.4 on macOS ignores it), so that copy alone is not trusted. On Linux
    LibreOffice finds fonts through fontconfig, and fontconfig's documented ``FONTCONFIG_FILE`` points it at a config that includes the
    system one plus the vendored static folders: no system install is needed there. macOS LibreOffice uses CoreText, which reads only the
    installed fonts, so on a Mac the static faces must be installed (scripts/install-deck-fonts.sh). Either way ``check_pdf_fonts`` is the
    proof: it fails the render unless the static faces were embedded. Returns the environment for the soffice call."""
    env = dict(os.environ)
    static = sorted({str(f.parent) for f in FONTS_DIR.glob("*/static/*.ttf")})
    dest = Path(profile) / "user" / "fonts"
    dest.mkdir(parents=True, exist_ok=True)
    for f in FONTS_DIR.glob("*/static/*.ttf"):
        shutil.copy2(f, dest / f.name)
    if sys.platform != "darwin":
        conf = Path(profile) / "fonts.conf"
        dirs = "".join(f"<dir>{d}</dir>" for d in static)
        conf.write_text('<?xml version="1.0"?><!DOCTYPE fontconfig SYSTEM "fonts.dtd"><fontconfig>'
                        f'<include ignore_missing="yes">/etc/fonts/fonts.conf</include>{dirs}<cachedir>{Path(profile) / "fc-cache"}</cachedir>'
                        '</fontconfig>')
        env["FONTCONFIG_FILE"] = str(conf)
    return env


_RUN = re.compile(r"<a:r>(.*?)</a:r>", re.S)


def named_families(pptx) -> set:
    """The look's families (Archivo, Source Sans 3) that a run with words names in the pptx's slides."""
    import zipfile   # noqa: PLC0415
    out = set()
    with zipfile.ZipFile(pptx) as z:
        for n in z.namelist():
            if not re.match(r"ppt/slides/slide\d+\.xml$", n):
                continue
            for run in _RUN.findall(z.read(n).decode("utf-8", "replace")):
                if not re.search(r"<a:t>[^<]*\S[^<]*</a:t>", run):
                    continue
                out.update(fam for fam in STATIC_FACES if f'typeface="{fam}"' in run)
    return out


def pdf_fonts(pdf) -> list:
    """``[(PostScript name without the subset tag, embedded)]`` from poppler's ``pdffonts``."""
    exe = shutil.which("pdffonts") or ("/opt/homebrew/bin/pdffonts" if Path("/opt/homebrew/bin/pdffonts").exists() else None)
    if not exe:
        raise FontsNotEmbedded("pdffonts (poppler) is not installed, so the LOOK_V3 PDF's fonts cannot be checked; install poppler "
                               "(brew install poppler, apt install poppler-utils)")
    out = subprocess.run([exe, str(pdf)], check=True, capture_output=True, text=True, timeout=60).stdout.splitlines()
    rows = []
    for line in out[2:]:
        parts = line.split()
        if len(parts) < 5:
            continue
        # name type [type word] encoding emb sub uni id gen: emb is the fifth column from the end
        rows.append((re.sub(r"^[A-Z]{6}\+", "", parts[0]), parts[-5] == "yes"))
    return rows


def check_pdf_fonts(pptx, pdf) -> dict:
    """Under LOOK_V3: every family the pptx names (Archivo, Source Sans 3) must reach the PDF as its vendored static faces, embedded, and no
    Archivo / SourceSans3 face outside the static set (a variable instance) may appear. Raises FontsNotEmbedded naming the one-command fix.
    Returns ``{"named": [...], "embedded": [...]}``."""
    named = named_families(pptx)
    rows = pdf_fonts(pdf)
    problems = []
    for fam in sorted(named):
        prefix, ok = _PS_PREFIX[fam], STATIC_FACES[fam]
        faces = [(n, e) for n, e in rows if n.startswith(prefix)]
        if not any(n in ok and e for n, e in faces):
            problems.append(f"{fam} is named in the deck but no static {fam} face is embedded in the PDF (LibreOffice substituted it)")
    for n, e in rows:
        fam = next((f for f, p in _PS_PREFIX.items() if n.startswith(p)), None)
        if fam and n not in STATIC_FACES[fam]:
            problems.append(f"{n} is a variable font's instance, not a static face (the hairline-weight bug)")
        elif fam and not e:
            problems.append(f"{n} is used but not embedded")
    if problems:
        raise FontsNotEmbedded(f"{Path(pdf).name}: " + "; ".join(problems) + f". Fix: {FONT_FIX}.")
    return {"named": sorted(named), "embedded": sorted({n for n, e in rows if e})}


#: The tools the full render needs on the PATH: LibreOffice for the PDF, poppler for the page PNGs (and pdffonts for the LOOK_V3 check).
RENDER_TOOLS = ("soffice", "pdftoppm")


def render_mode() -> str:
    """``full`` or ``web``, from NAPKIN_DECK_RENDER. ``web``: always the web render. ``auto`` (the deck image's default): the full render
    when LibreOffice and poppler are on this machine, else the web render, so an image without them never fails a build. Unset or
    anything else: the full render (a machine without LibreOffice then fails the render step and says so)."""
    mode = os.environ.get("NAPKIN_DECK_RENDER", "").strip().lower()
    if mode == "web":
        return "web"
    if mode == "auto":
        return "full" if all(shutil.which(t) for t in RENDER_TOOLS) else "web"
    return "full"


def web_render() -> bool:
    """deck-cloud: the web render (NAPKIN_DECK_RENDER=web, or auto on a machine without LibreOffice or poppler): the build writes deck.pptx
    (python-pptx) and deck.html and skips only the LibreOffice PDF, the page PNGs and the PDF-based visual QA (so no repair loop). The PDF
    is printed from deck.html by the web host. With LibreOffice in the image (auto) the full render runs and the repair loop with it."""
    return render_mode() == "web"


#: What report.qa says when the PowerPoint was not drawn and looked at (web render mode).
NO_PPTX_CHECK = ("The PowerPoint was not visually checked here (no LibreOffice in this environment): its geometry was checked by estimate, and "
                 "the web deck and the PDF fit their text in the browser down to a floor; a slide whose words still do not fit is on What needs you.")
#: The geometry checks (qa_render, on the pptx with no PDF) whose findings say a slide's words do not fit; in web render mode no repair loop
#: takes them, so each such slide is one line on meta.needs_you (pitch_ready.sync_fit_needs).
WEB_FIT_CHECKS = ("text_overflow", "word_break")


def to_pdf(pptx, outdir, timeout: int = 180):
    """Convert a pptx to PDF with LibreOffice, in a private profile (``-env:UserInstallation``) that is removed afterwards.
    Two soffice processes that share a profile hand the second job to the first and exit 0 with no PDF, so every call gets its own.
    Under LOOK_V3 the vendored static fonts are offered to LibreOffice and the PDF is then checked with ``pdffonts``: a substitute or a
    variable instance raises FontsNotEmbedded (the gate and every LOOK_V3 render fail rather than ship the wrong type)."""
    profile = tempfile.mkdtemp(prefix="deck_lo_")
    try:
        env = _load_vendored_fonts(profile) if spec.LOOK_V3 else None
        done = subprocess.run([_soffice(), f"-env:UserInstallation=file://{profile}", "--headless", "--convert-to", "pdf", "--outdir", str(outdir), str(pptx)],
                              check=True, capture_output=True, timeout=timeout, env=env)
    finally:
        shutil.rmtree(profile, ignore_errors=True)
    if spec.LOOK_V3 and pptx and outdir:   # a test seam may pass no pptx: nothing was rendered, so nothing to check
        pdf = Path(outdir) / (Path(pptx).stem + ".pdf")
        if pdf.exists():
            check_pdf_fonts(pptx, pdf)
    return done


def _lean_prefs(profile: dict | None) -> dict:
    """deck-less-text: the type's own lean caps (``recipe.density.lean``) for the layout plan's lean target (spec.lean_budget); ``{}`` with
    none, or with the switch off."""
    from . import less_text   # noqa: PLC0415
    lean = (((profile or {}).get("recipe") or {}).get("density") or {}).get("lean")
    return {"lean_caps": lean} if (less_text.on() and isinstance(lean, dict) and lean) else {}


def _recipe_prefs(profile: dict, fmt: str, level: str | None = None) -> dict:
    """deck-types: what the layout plan takes from the type's recipe (profiles.recipe): ``{prefer, prefer_type}`` (when the recipe prefers a layout
    the catalogue can draw) and ``{roles, windows}`` (its density), only with spec.RECIPES and spec.LOOK_V3 on; ``{}`` otherwise, so the plan's
    prefs are today's byte for byte."""
    if not profiles.recipes_on():
        return {}
    r = profiles.recipe(profile, fmt, level)   # deck-less-text: the recipe's lean_layouts apply only at density lean
    out = {"prefer": r["layouts"], "prefer_type": r["type"]} if r["layouts"] else {}
    return {**out, "roles": r["density"]["roles"], "windows": r["density"]["windows"]}   # slice 4: the type's density roles and word windows


def _recorded_stages(stages: Path) -> set:
    """The model stages already recorded in a stages folder (their files exist): what a type change can reuse for free."""
    files = {**STAGE_FILES, **INVESTOR_STAGE_FILES}
    return {k for k, fn in files.items() if (stages / fn).exists()}


def _keep_cached(a, k: str, p: Path, rep: dict) -> bool:
    """Package 12 (stage checks): whether the recorded stage file ``p`` (stage ``k``) is replayed. On a live run a file that fails its stored
    check (stages.missing_fields with stored=True: what the assembler cannot build from) is dropped, with the files written after it, so the
    stage is made again instead of replayed; the drop is in ``rep['dropped']``. Never on a replay (nothing could make it again: it replays as
    before) and never a file a person edited (its ``person`` record): their words are not thrown away."""
    if not a.live:
        return True
    from . import gate_edit, stages   # noqa: PLC0415
    try:
        obj = json.loads(p.read_text())
    except ValueError:
        obj = None
    if isinstance(obj, dict) and obj.get("person"):
        return True
    gone = stages.missing_fields(k, obj, stored=True)
    if not gone:
        return True
    p.unlink()
    later = gate_edit._drop(a.stages, list(gate_edit.COMPANIONS.get(k, ())) + (gate_edit.downstream(k) if k in gate_edit.ORDER else []))
    rep.setdefault("dropped", []).append({"stage": k, "file": p.name, "missing": gone, **({"also": later} if later else {})})
    print(f"[!] {p.name} dropped, to be written again: it has no {'; '.join(gone)}", file=sys.stderr)
    return False


def _type_change(a, profile: dict) -> dict:
    """deck-types slice 6 (design.precedence.changing_later): what building as ``profile`` costs from what --stages holds. Free (every stage the
    type runs is recorded): code only, seconds. Otherwise a deck built before (some model stage recorded) changing type needs new writing: with
    --live it is refused before any call unless the person confirmed (--confirm-stages), naming the stages; without --live the missing stages
    are reported as today. A first build (nothing recorded) is not a change. Pictures are never part of it: a type change plans no picture job
    of its own, and a made or approved picture keeps its record."""
    recorded = _recorded_stages(a.stages)
    tc = profiles.type_change(profile, recorded)
    out = {"free": tc["free"], "needs": tc["needs"], "recorded": sorted(recorded)}
    model = recorded - set(profiles.CHANGE_OPTIONAL)
    if tc["needs"] and model:
        out["line"] = profiles.change_sheet(None, profile, recorded)["line"]
        if a.live and not a.confirm_stages and not getattr(a, "same_type", False):
            raise SystemExit(f"refused: {profiles.NeedsStages(profile['id'], tc['needs'])}")
    return out


def _protect_boxes(a, deck: dict) -> dict:
    """deck-slide-size: asset id -> the protect boxes (``keep``) of each Production picture the deck binds (stages/production.json), so a re-crop
    at 4:3 or A4 that cuts them is a finding. Empty without a Production file."""
    pf = a.stages / "production.json"
    if not pf.is_file():
        return {}
    try:
        items = (json.loads(pf.read_text()) or {}).get("items") or {}
    except (OSError, ValueError):
        return {}
    used = {(sl.get("image") or {}).get("asset") for s in deck["slides"].values() for sl in (s.get("slots") or {}).values() if isinstance(sl, dict)}
    out = {}
    for it in items.values():
        aid = "img_" + str(it.get("sha256") or "")[:12]
        if it.get("keep") and aid in used:
            out[aid] = it["keep"]
    return out


def _explicit_size(a, deck_ctx, answers: dict | None = None) -> str | None:
    """The size a person asked for: --size > the Deck document's look.size.canvas > their answer to the intake's size card (not a skip)."""
    lk = (deck_ctx.get("look") if isinstance(deck_ctx, dict) else None) or {}
    dsz = lk.get("size")
    dsz = dsz.get("canvas") if isinstance(dsz, dict) else dsz
    dsz = dsz if dsz in spec.SLIDE_SIZES else None
    ans = (answers or {}).get(intake.SIZE_QUESTION_ID) or {}
    asz = ans.get("option_id") if isinstance(ans, dict) and not ans.get("skipped") else None
    return a.size or dsz or (asz if asz in spec.SLIDE_SIZES else None)


def _master_size(a, explicit: str | None) -> str | None:
    """deck-slide-size: a --master's own size (one of spec.SLIDE_SIZES), None without a master. Refused (SystemExit) when the master is none of
    the three (the renderer never draws a geometry other than the slide's) or when a size was asked that differs from it (a master fixes its
    own size and is never converted). run_deck calls it right after reading the inputs, before any paid stage."""
    if not a.master:
        return None
    from pptx import Presentation   # noqa: PLC0415
    m = Presentation(str(a.master))
    msz = themes.size_by_emu(int(m.slide_width), int(m.slide_height))
    w_, h_ = int(m.slide_width) / 914400, int(m.slide_height) / 914400
    if msz is None:
        raise SystemExit(f"refused: the master {Path(a.master).name} is {w_:.2f} x {h_:.2f} in, none of the slide sizes the deck draws "
                         f"({', '.join(spec.SLIDE_SIZES)}): use a master of one of those sizes")
    if explicit and msz != explicit:
        raise SystemExit(f"refused: the master {Path(a.master).name} is {msz} and the size asked is {explicit}: a master fixes its own slide size "
                         "and is never converted. Drop the size (the master's is used) or use a master of that size")
    return msz


def _resolve_size(a, deck: dict, deck_ctx, rec: dict | None, answers: dict | None = None) -> str:
    """deck-slide-size: the deck's slide size, stamped once (``deck.meta.preferences.size``, the one place every reader takes it from) before the
    pictures and the plan. Precedence: the person's (``_explicit_size``) > a .potx master's own size (always over the recipe, 16:9 too) > the
    recipe's (deck-types slice 8: a tender and the read format default to A4; only with the recipes on) > 16:9. Nothing is stamped when
    nobody gave a size and the result is 16:9, so a 16:9 deck is today's. Returns the size name."""
    explicit = _explicit_size(a, deck_ctx, answers)
    msz = _master_size(a, explicit)
    if explicit:
        name, source = explicit, "person"
    elif msz:   # a master's own size wins over a recipe's, whatever it is
        if msz == spec.SIZE_DEFAULT:
            return spec.SIZE_DEFAULT
        name, source = msz, "master"
    elif rec and rec.get("size") and rec["size"] != spec.SIZE_DEFAULT:
        name, source = rec["size"], "recipe"
    else:
        return spec.SIZE_DEFAULT
    deck["meta"].setdefault("preferences", {})["size"] = {"canvas": name, "source": source}
    return name


def _stamp_type(deck: dict, profile: dict, choice: dict, fmt: str | None = None) -> None:
    """Record the deck type in the deck: ``meta.built_from.type`` (the profile id) and ``.profile`` (id,
    label, how it was chosen and why), and ``meta.profile`` when the person was asked (answered or skipped)
    or the type is not a legacy one. A plain default agency or investor deck stays as it always was."""
    rec = {"id": profile["id"], "label": profile["label"], "source": choice["source"], "note": choice["note"]}
    if choice.get("evidence"):   # deck-types: an inferred type carries the words it was read from (Review quotes them, with Change)
        rec["evidence"] = list(choice["evidence"])
    if fmt and profiles.recipes_on():   # deck-types: the format the recipe was resolved for
        rec["format"] = fmt
    deck["meta"]["built_from"] = {**deck["meta"]["built_from"], "type": profile["id"], "profile": rec}
    if profile["arrange"] == "spine" or choice["source"] in ("answer", "skipped", "pick", "inferred"):
        deck["meta"]["profile"] = rec


def _replay_agency(a, ctx: dict, rep_look: dict) -> tuple[dict | None, bool]:
    """The agency look this build uses, and whether the deck opted out. A deck keeps the look it was built with: the first build with an
    agency look copies the --agency-look JSON into the run folder (``look.json``) and every later build replays that copy, so a recorded run
    replays byte for byte and the agency's changes never re-dress a deck on their own. A deck built before there was an agency look (a
    ``deck.json`` already in the run folder and no ``look.json``) keeps its look too. ``--update-look`` (the person's "update to current
    look") takes the current look and records it. Returns (agency JSON or None, use)."""
    lp = (ctx.get("look") or {}).get("agency_look") or {} if ctx else {}
    use = not (a.no_agency_look or lp.get("use") is False)
    current = json.loads(a.agency_look.expanduser().read_text()) if a.agency_look else None
    rec_path = a.out / "look.json"
    raw = json.loads(rec_path.read_text()) if rec_path.exists() else None
    recorded = ({"agency": raw["agency"], "applied_at": raw.get("applied_at") or ""} if raw and "agency" in raw
                else {"agency": raw, "applied_at": ""} if raw else None)   # a copy made before applied_at existed is the bare look
    # An update is a person's request, kept in the document: it counts only while it is newer than the look last applied, so it never re-reads
    # the agency's look on every later build. --update-look is the request made now.
    asked = str(lp.get("update_requested") or "")
    update = bool(a.update_look or (asked and (recorded is None or asked > recorded["applied_at"])))
    if recorded and not update:
        if current and current.get("rev") != recorded["agency"].get("rev"):
            rep_look["notice"] = (f"Your agency's look changed since this deck was built (rev {recorded['agency'].get('rev')} to {current.get('rev')}). This deck keeps the look it "
                                  "has; choose 'update to current look' to take the new one.")
        return recorded["agency"], use
    if not recorded and (a.out / "deck.json").exists() and not update:
        if current:
            rep_look["notice"] = "This deck was built before your agency's look was set up and keeps its look. Choose 'update to current look' to dress it."
        return None, use
    if current:
        import datetime   # noqa: PLC0415
        rec_path.write_text(json.dumps({"agency": current, "applied_at": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%fZ")},
                                       indent=1, ensure_ascii=False))
    return current, use


def _strict_default(profile: dict, fmt: str, style, kit) -> bool:
    """deck-types slice 4: the recipe's brand strictness, the default of the strict_brand preference. It applies only when an agency Style Pack
    or a Brand Clan is attached (design: 'on when an agency pack is present'): with neither there is no kit to be strict to, and strict mode would
    only take the agency look away. A person's own strict_brand choice (look.strict_brand, --strict-brand) always wins."""
    has_pack = style is not None and getattr(style, "source", "") != "built-in default"
    return bool(profiles.recipe(profile, fmt)["brand"]["strict"]) and (has_pack or look._present(look.brand_tokens(kit)))


def _stamp_look(a, deck: dict, brand: dict | None, rep: dict, ctx: dict | None = None, profile: dict | None = None) -> None:
    """Resolve the deck's look (look.py) and stamp it: ``meta.brand`` (what the renderers read), ``meta.theme`` (what a reader sees) and the
    client's logo as a deck asset. With no --style, no agency look and no --brand nothing is written, so today's decks and every golden are
    unchanged. A Style Pack that cannot be used is never skipped silently: ``meta.style_hold`` and the report say so."""
    ctx = ctx or {}
    client = deck["meta"].get("client") or a.client
    style, pack_src = None, a.style or ctx.get("pack")
    if pack_src:
        from visuals import style as vstyle   # noqa: PLC0415 (a sibling package of engine/deck, imported only when a pack is given)
        try:
            if isinstance(pack_src, tuple) and not ((pack_src[0].get("kit") or {}).get("published")):
                raise vstyle.StyleError("the attached Style Pack's version is not published (kit.published is empty): a steward publishes it before a deck uses it")
            style = vstyle.load(*pack_src, forbid=[client]) if isinstance(pack_src, tuple) else vstyle.load(pack_src, forbid=[client])
        except (vstyle.StyleError, OSError) as e:   # a pack that breaks its rules is not used, and pictures are held until it is fixed
            rep["style_pack"] = {"used": False, "hold": True, "error": str(e)}
            deck["meta"]["style_hold"] = {"reason": str(e), "pack": Path(str(a.style)).name if a.style else "attached Style Pack"}
        else:
            rep["style_pack"] = {"used": True, "hash": style.hash, "warnings": style.warnings, "sent_references": [r.name for r in style.references],
                                 "withheld_references": style.withheld}
    look_rep: dict = {}
    agency, use = _replay_agency(a, ctx, look_rep)
    lp = ctx.get("look") or {}
    wears = (lp.get("brand") or {}).get("wears") or a.wears if ctx else a.wears
    # The client's Brand Clan wins over the agency look (Brand Clan phase 2; owner 2026-11-23): with one attached and no wears chosen in the
    # document or on the command line, the deck wears the client. A person's own choice (look.brand.wears, --wears) still stands.
    if ctx and not (lp.get("brand") or {}).get("wears") and a.wears == "agency" and look._present(look.brand_tokens(ctx.get("brand"))):
        wears = "client"
    wears_problem = None
    if wears not in look.WEARS:   # an unknown value never crashes a build: the default stands and the problem is said
        wears_problem = f"look.brand.wears {wears!r} is not one of {', '.join(look.WEARS)}: the deck wears the agency"
        wears = "agency"
    strict = bool(lp.get("strict_brand")) or a.strict_brand
    if profile and profiles.recipes_on() and "strict_brand" not in lp and not a.strict_brand:
        strict = _strict_default(profile, a.format, style, ctx.get("brand"))   # deck-types slice 4: the type's default (person > recipe)
    got = look.resolve(wears=wears, strict_brand=strict, brand_file=brand, brand=look.brand_tokens(ctx.get("brand")), style=style,
                       agency=agency, use_agency=use, client=client)
    if got.brand:
        deck["meta"]["brand"] = got.brand
    if wears_problem:
        look_rep.setdefault("problems", []).append(wears_problem)
        if got.theme:
            got.theme["problems"].append(wears_problem)
    if got.theme:
        if got.logo:
            try:
                aid, rec = look.make_logo_asset(got.logo, a.out / "assets")
                deck.setdefault("assets", {})[aid] = rec
                got.theme["logo"] = {"asset": aid, "placement": got.logo["placement"]}
                _logo_on_dark(a, deck, got)   # deck-simple-plan: the treatment that reads on the dark slides that carry the logo
            except look.LogoError as e:
                note = f"The client's logo could not be placed: {e}"
                got.theme.setdefault("held", []).append(note)
                got.theme["problems"].append(note)
        deck["meta"]["theme"] = got.theme
        look_rep.update(source=got.theme["source"], problems=got.theme["problems"], derived=got.theme["derived"], held=got.theme.get("held", []))
    if agency or look_rep.get("notice"):
        deck["meta"].setdefault("preferences", {})["agency_look"] = {"use": use, "source": "person" if (a.no_agency_look or ((ctx.get("look") or {}).get("agency_look") or {}).get("by")) else "default"}
    if look_rep:
        rep["look"] = look_rep


def _logo_on_dark(a, deck: dict, got) -> None:
    """``meta.theme.logo.on_dark``: the logo every dark slide that carries it draws (the cover, the close, the next step), measured against
    the theme's ink (the dark slides' ground): as it is when it reads, another of the kit's logos when that reads, else on a paper plate
    (look.logo_on_ground). A logo that cannot be measured keeps today's drawing, and the deck says why."""
    cols = (got.theme or {}).get("colors") or {}
    if not (cols.get("ink") and cols.get("paper")):
        return
    try:
        png, how, share = look.logo_on_ground(got.logo["data"], got.logos, cols["ink"], cols["paper"])
        rec_id = got.theme["logo"]["asset"]
        if how != "as_is":
            rec_id, rec = look.make_logo_asset({"data": png}, a.out / "assets")
            deck.setdefault("assets", {})[rec_id] = rec
        got.theme["logo"]["on_dark"] = {"asset": rec_id, "treatment": how, "reads": share}
    except Exception as e:   # noqa: BLE001 - the logo is still drawn as before
        got.theme.setdefault("problems", []).append(f"The logo's contrast on the dark slides could not be checked: {e}")


def _stamp_pinned(a, deck: dict, deck_ctx: dict | None) -> set:
    """Stamp ``deck.slides.<id>.pinned`` from the person's review (``--review FILE``, or the document's ``review``): a pinned slide is left alone by the
    plan's fixes and by the repair loop. Models never write it. Returns the pinned slide ids (none when there is no review)."""
    review = {}
    if a.review and a.review.exists():
        raw = json.loads(a.review.read_text())
        review = raw.get("review", raw) if isinstance(raw, dict) else {}
    elif (deck_ctx or {}).get("review"):
        review = deck_ctx["review"]
    out = {sid for sid in (review.get("pinned") or {}) if sid in deck["slides"]}
    for sid in sorted(out):
        deck["slides"][sid]["pinned"] = True
    return out


def _review_vouched(a) -> dict:
    """Package 65 (I vouch for it): ``review.vouched`` of the ``--review`` file, ``{<part id>: {by, at}}`` (the document's
    ``intake.verified`` entries that name a part of a slide, as the middleware carries them); {} when there is none."""
    if not getattr(a, "review", None) or not a.review.exists():
        return {}
    try:
        raw = json.loads(a.review.read_text())
    except (OSError, ValueError):
        return {}
    rv = raw.get("review", raw) if isinstance(raw, dict) else {}
    got = rv.get("vouched") if isinstance(rv, dict) else None
    return {str(k): {"by": str(v.get("by") or ""), "at": str(v.get("at") or ""), **({"sha": str(v["sha"])[:64]} if v.get("sha") else {})}
            for k, v in got.items() if isinstance(v, dict)} if isinstance(got, dict) else {}   # sha: the words vouched for (slide_edit.vouch_holds)


def _review_layouts(a, deck: dict) -> dict:
    """G3 57: the person's layout picks from the ``--review`` file (``review.layouts`` ``{slide id: {id, slide_key?}}``, server.with_layouts)
    as ``{slide id: layout id}`` for this deck: a pick carrying the slide's key goes to the slide that holds that key now (Move out, Make this
    slide and Bring back renumber the slides); one whose slide left the deck is dropped, never laid on another slide."""
    if not getattr(a, "review", None) or not a.review.exists():
        return {}
    try:
        raw = json.loads(a.review.read_text())
    except (OSError, ValueError):
        return {}
    rv = raw.get("review", raw) if isinstance(raw, dict) else {}
    got = rv.get("layouts") if isinstance(rv, dict) else None
    if not isinstance(got, dict):
        return {}
    from .slide_edit import rekey, slide_keys   # noqa: PLC0415
    keys = (deck.get("meta") or {}).get("slide_keys") or slide_keys(deck)
    rows = rekey([{"slide": sid, **v} for sid, v in got.items() if isinstance(v, dict) and isinstance(v.get("id"), str)], keys, "slide")
    return {r["slide"]: r["id"] for r in rows if not r.get("gone") and r["slide"] in deck.get("slides", {})}


def _record_layout_picks(deck: dict, picks: dict) -> None:
    """``deck.meta.layout_picks``: each pick of the person's and whether the slide is drawn in it, with why not in their words (the page
    shows a pick as done, or as not applied with why: never as waiting for ever)."""
    if not picks:
        return
    out = {}
    for sid, lid in picks.items():
        lay = (deck["slides"].get(sid) or {}).get("layout") or {}
        if lay.get("id") == lid:
            out[sid] = {"id": lid, "status": "drawn"}
        else:
            out[sid] = {"id": lid, "status": "refused", "why": "this slide's words do not fit that layout, so it is drawn in the deck's own pick"}
    deck.setdefault("meta", {})["layout_picks"] = out


def _apply_slide_edits(a, deck: dict, deck_ctx: dict | None, rep: dict) -> dict:
    """Package 64: the person's changes on built slides (``review.edits``, read as ``_stamp_pinned`` reads the review) applied to the deck in
    place by slide_edit, before the plan, the lean cut, the repair loop and validate, so every check reads the person's words. An entry that
    could not be applied is one line on meta.needs_you, never a failed build; ``rep['slide_edits']`` says what was done."""
    from . import slide_edit   # noqa: PLC0415
    from .pitch_ready import add_needs   # noqa: PLC0415
    review = {}
    if a.review and a.review.exists():
        raw = json.loads(a.review.read_text())
        review = raw.get("review", raw) if isinstance(raw, dict) else {}
    elif (deck_ctx or {}).get("review"):
        review = deck_ctx["review"]
    meta = deck.setdefault("meta", {})
    keys = {**slide_edit.slide_keys(deck), **{k: v for k, v in (meta.get("slide_keys") or {}).items() if k in deck.get("slides", {})}}
    meta["slide_keys"] = keys   # a slide added since (the needs-a-person page, Sources) gets its key too
    edits = review.get("edits") if isinstance(review, dict) else None
    if not edits:
        return {"applied": [], "skipped": []}
    got = slide_edit.apply(deck, edits, keys)
    for sid, text in slide_edit.needs_lines(deck, got):
        add_needs(deck, "check", text, sid, check="slide_edit")
    rep["slide_edits"] = {"applied": len(got["applied"]), "skipped": got["skipped"]}
    # which entries these files hold, by id, for the page: it shows a skipped one as skipped (never its words on the slide) and hashes the
    # next edit of that line from deck.json; the server's built_review counts only the applied ones (and the quiet skips) as built
    deck.setdefault("meta", {})["slide_edits"] = {"applied": list(got["applied"]), "theirs": list(got.get("theirs") or []),
                                                  "skipped": [{k: x[k] for k in ("id", "part", "why", "quiet") if k in x} for x in got["skipped"]]}
    return got


def _density_level(a, deck_ctx, size, rec: dict | None) -> tuple:
    """``(level, the document's own level or None)``: the density the layout plan runs at (deck-types: person > size (A4: detailed) > recipe >
    default; no notes means nowhere for a moved point to go, so nothing leaves the slide). Read before stage e too, so its copy chief is held
    to the lean caps the plan and validate will hold the slides to (owner decision 10)."""
    lk = (deck_ctx.get("look") if isinstance(deck_ctx, dict) else None) or {}
    dl = lk.get("density")
    dl = dl.get("level") if isinstance(dl, dict) else dl
    dl = dl if dl in spec.DENSITY_LEVELS else None
    level = a.density or dl or ((spec.SIZE_DENSITY_DEFAULTS.get(size) or (rec["density"]["level"] if rec else spec.DENSITY_DEFAULTS.get(a.format))) if spec.LOOK_V2 else None)
    if a.no_notes:
        level = "detailed"
    return level, dl


def _room_plan(a, deck: dict, deck_ctx, size, profile: dict, rec: dict | None):
    """Package 49: the layout plan as this build will run it after the pictures (density, text mode, notes, the type's preferences and the
    person's layout swaps), for imagegen.hold_no_room to ask before anything is paid for. Returns ``fn(deck) -> planned deck``."""
    from . import layouts, less_text   # noqa: PLC0415
    level, _dl = _density_level(a, deck_ctx, size, rec)
    lk = (deck_ctx.get("look") if isinstance(deck_ctx, dict) else None) or {}
    swaps = {k: v for k, v in (lk.get("layouts") or {}).items() if isinstance(v, str)}
    swaps.update(_review_layouts(a, deck))
    swaps.update(item.split("=", 1) for item in a.layout if "=" in item)
    tm = (deck["meta"].get("preferences") or {}).get("text_mode")
    tm = tm.get("mode") if isinstance(tm, dict) else tm
    asked = a.text_mode or (deck_ctx or {}).get("text_mode")
    tm = asked if asked in spec.TEXT_MODES else tm
    lt_level = level if less_text.lean_applies(deck, level) else None
    prefs = {"density": level, "text_mode": tm, "notes": not a.no_notes, **_recipe_prefs(profile, a.format, lt_level), **_lean_prefs(profile)}

    def plan_fn(d):   # the trial copy as the plan will see it: a clean export's planning lines in the notes, lean's split lines
        if a.clean_export and profile.get("kind") != "investor":
            export_clean.scrub(d)
        if lt_level:
            less_text.split_insight(d, lt_level)
            less_text.split_routes(d, lt_level)
        return layouts.plan(d, prefs=prefs, swaps={k: v for k, v in swaps.items() if k in d["slides"]})[0]
    return plan_fn


def round_assets(out: Path, folder: Path, deck: dict) -> int:
    """deck-carry fix 8: a repair round renders into its own folder (out/repair/round-N), and the renderer reads a deck asset (the cover's
    logo above all: render_pptx._logo_file) from ``assets/`` beside the deck it writes. The round had none, so every round drew no logo, the
    checklist's k_logo_cover got worse and the gate threw the round away (UAT all-features run, 2026-12-10: two rounds, nothing kept). Each
    asset file the deck records is copied from the build's folder into the round's. Returns how many were copied."""
    n = 0
    for rec in (deck.get("assets") or {}).values():
        f = rec.get("file") if isinstance(rec, dict) else None
        if not f or Path(f).is_absolute() or ".." in Path(f).parts:
            continue
        src, dst = Path(out) / f, Path(folder) / f
        if src.is_file() and not dst.exists():
            dst.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(src, dst)
            n += 1
    return n


def _repair(a, inp, profile: dict, deck: dict, findings: list, qa: dict, pics, placed: set, rep: dict, base_deck: dict, pinned: set, swaps: dict, level, tm, policy: dict, pptx):
    """The repair loop (repair.py) on the finished build: round 0 is what was just written into ``a.out``. Writes issues.json always (the loop is on), and
    when a round ran: repair.json, repair_record.json, out/repair/ (the base deck, every round's folder, round 0's files) and the report's repair section;
    when a round was kept, the kept round's files become the deck's (deck.json, validation.json, qa.json, layouts.json, deck.pptx, deck.pdf) and the web deck, the
    PNGs and the HyperFrames project are made again from it. Returns the deck, findings and placed set the run ends with."""
    from . import layouts, stages
    from . import less_text as _lt   # noqa: PLC0415
    out = a.out
    if not (out / "deck.pptx").exists():   # nothing was rendered (a renderer stubbed out): the loop never starts
        return deck, findings, placed

    def render_fn(d, folder, f):
        round_assets(out, folder, d)   # the cover logo and every deck asset render from the round's own folder, as from the build's
        if render_seam:
            got = render_seam(d, folder, f)
        else:
            pic_f, pl, ic = [], set(), {}
            render_pptx.render(d, inp, folder / "deck.pptx", a.master, f, animate=a.animate or spec.pptx_animate() or False, layouts_out=folder / "layouts.json", pictures=pics, picture_findings=pic_f,
                               placed=pl, notes=not a.no_notes, no_plan=a.no_layout_plan, icons=ic, clean=a.clean_export,
                               protect=_protect_boxes(a, d) if themes.size_of(d) != spec.SIZE_DEFAULT else None,   # deck-slide-size: as the first render
                               assets_dir=out)   # the logo is read from the run folder, never the round's own
            got = {"pptx": folder / "deck.pptx", "pic_findings": pic_f, "placed": pl, "icons": ic}
        return {**got, "pptx": got["pptx"] if got.get("pptx") and Path(got["pptx"]).exists() else None}

    def pdf_fn(p, folder):
        if pdf_seam:
            return pdf_seam(p, folder)
        try:
            to_pdf(p, folder)
        except (subprocess.SubprocessError, RuntimeError, OSError):   # no PDF for this round: it loses its pixels, so the gate cannot keep it
            return None
        return folder / "deck.pdf" if (folder / "deck.pdf").exists() else None

    def qa_fn(p, pdf, folder, f):
        return (qa_seam or qa_render.run)(p, pdf, folder, f)

    def call_fn(request):
        return stages.repair_copy(deck, inp, profile, request)

    def spent() -> float:
        return sum((_price_stage(v or {}).get("usd") or 0) for v in rep["stages"].values())

    record = None
    for p in (a.stages / "repair_record.json", out / "repair_record.json"):
        if not p.exists():
            continue
        try:
            got = json.loads(p.read_text())
        except ValueError:
            continue
        if p.parent == a.stages or got.get("stages") == str(a.stages.resolve()):   # out/'s record is used only when it was written for these --stages
            record = got
            break
    ctx = {"inp": inp, "audience": a.audience, "clean": a.clean_export, "policy": policy, "library": layouts.load(), "prefs": {"density": level, "text_mode": tm, "notes": not a.no_notes, **_recipe_prefs(profile, a.format, level if _lt.lean_applies(deck, level) else None), **_lean_prefs(profile)}, "swaps": swaps, "base_deck": base_deck,
           "pinned": pinned, "out": out, "stages": a.stages, "live": a.live, "approve_shorten": a.approve_shorten, "call_fn": call_fn, "spent": spent,
           "run_cap": repair.run_cap(), "shorten_ledger": _shorten_ledger(a, inp, deck), "record": record, "render_fn": render_fn, "pdf_fn": pdf_fn, "qa_fn": qa_fn}
    iss0 = repair.I.derive(findings, qa, deck, policy, 0)
    (out / "issues.json").write_text(json.dumps(iss0, indent=1, ensure_ascii=False))
    if not policy["max_rounds"] or not [i for i in iss0 if i["severity"] in policy["repair_on"] and i["source"] != "critic"]:
        return deck, findings, placed   # max_rounds 0 still writes issues.json, and a clean deck runs no round
    shutil.rmtree(out / "repair", ignore_errors=True)
    t = time.time()
    m0 = repair.existing(deck, findings, qa, out, ctx)
    if not m0["ok"]:   # the QA could not be read: lost coverage, so no round (S6)
        return deck, findings, placed
    res = repair.run(ctx, m0)
    if not res["ran"] and not res["skipped"]:
        return deck, findings, placed
    (out / "repair").mkdir(exist_ok=True)
    (out / "repair" / "base_deck.json").write_text(json.dumps(base_deck, indent=1, ensure_ascii=False, default=str))
    final = res["final"]
    n = res["final_round"]
    if res["ran"] and n:   # a kept round: its files become the deck's; round 0's go to out/repair/round-0
        r0 = out / "repair" / "round-0"
        r0.mkdir(parents=True, exist_ok=True)
        for name in ("deck.json", "validation.json", "qa.json", "layouts.json", "deck.pptx", "deck.pdf", "issues.json"):
            if (out / name).exists():
                shutil.copyfile(out / name, r0 / name)
        folder = final["folder"]
        for name in ("deck.json", "validation.json", "qa.json", "layouts.json", "deck.pptx", "deck.pdf"):
            if (folder / name).exists():
                shutil.copyfile(folder / name, out / name)
            elif name == "deck.pdf":
                (out / name).unlink(missing_ok=True)
        deck, findings, placed = final["deck"], final["findings"], (final.get("placed") or placed)
        rep["validation"] = validate.summary(findings, deck)
        render_web.render(deck, inp, out / "deck.html", findings, pictures=pics, placed=placed if pics else None, look=not a.no_layout_plan,
                          icons=final.get("icons"), clean=a.clean_export)
        if a.hyperframes:
            render_hyperframes.render(deck, inp, out / "hyperframes", findings, builds=a.builds, pictures=pics, placed=placed if pics else None, look=not a.no_layout_plan)
        if (out / "deck.pdf").exists():
            (out / "png").mkdir(exist_ok=True)
            subprocess.run(["pdftoppm", "-png", "-r", "60", str(out / "deck.pdf"), str(out / "png" / "slide")], check=False)
        rep["qa"] = _qa_line(final["qa"]["summary"], len(deck["order"])) if (final.get("qa") or {}).get("summary") else rep.get("qa")
    elif res["ran"]:   # nothing kept: the deck stays as built, with the policy stamped (a round ran) and its checks re-stamped
        deck["meta"]["repair_policy"] = policy
        (out / "deck.json").write_text(json.dumps(deck, indent=1, ensure_ascii=False, default=str))
        repair.stamp_qa(out, qa)
    (out / "issues.json").write_text(json.dumps(res["issues"], indent=1, ensure_ascii=False))
    (out / "repair.json").write_text(json.dumps(res["repair"], indent=1, ensure_ascii=False))
    rec_dir = a.stages if a.live else out
    rec_dir.mkdir(parents=True, exist_ok=True)
    (rec_dir / "repair_record.json").write_text(json.dumps({**res["record"], "stages": str(a.stages.resolve())}, indent=1, ensure_ascii=False))
    for k, row in res["stage_rows"].items():
        rep["stages"][k] = row
    rep["repair"] = {"policy_sha": res["repair"]["policy_sha"], "rounds": [{**x, "seconds": round(s, 1)} for x, s in zip(res["rounds"], res.get("secs") or [0] * len(res["rounds"]))],
                     "stopped": res["stopped"], "skipped": res["skipped"], "left_for_person": res["left"], "usd": round(res["usd"], 4)}
    if res["replayed"]:
        rep["repair"]["replayed"] = True
    rep["stages"]["repair"] = {"secs": round(time.time() - t, 2), "model": None, "usd": 0}
    kept = sum(1 for x in res["rounds"] if x["kept"])
    fixed = sum(1 for i in res["issues"] if i["status"] == "fixed")
    print(f"Repair: {len(res['rounds'])} round(s), {kept} kept, {fixed} fixed, {len(res['left'])} left for you, {res['usd']:.2f} USD" + (" (replayed)" if res["replayed"] else ""))
    return deck, findings, placed


def _qa_line(summary: dict, n_slides: int) -> str:
    """The stage h line for the report: the summary's counts, said against the slides that were checked. The summary's own
    line counts only the slides it flagged ('on 0 slides' for a clean deck), which reads as if nothing was checked."""
    line = str(summary.get("line", ""))
    tail = line[line.index(" ("):] if " (" in line else ""   # the by-check counts, as the summary wrote them
    return (f"QA: {summary.get('errors', 0)} errors, {summary.get('warnings', 0)} warnings on {n_slides} slides checked "
            f"({summary.get('slides_flagged', 0)} flagged)" + tail)


def _price_stage(row: dict) -> dict:
    """A stage's report row with its dollars filled in. A ``usd`` the transport reported is kept as it is. Otherwise, where
    the row names a model and holds tokens (``prompt_tokens``/``completion_tokens``, or ``tokens_in``/``tokens_out``), usd is
    an ESTIMATE from the price table (spec.estimate_usd) and ``usd_estimated`` says so. Rows with no tokens stay at 0."""
    if row.get("usd") or not row.get("model"):
        return row
    tin = row.get("prompt_tokens") or row.get("tokens_in") or 0
    tout = row.get("completion_tokens") or row.get("tokens_out") or 0
    usd = spec.estimate_usd(row["model"], tin, tout, row.get("cache_read_tokens") or 0, row.get("cache_creation_tokens") or 0)
    return {**row, "usd": usd, "usd_estimated": True} if usd else row


def _needs_intake(inp) -> bool:
    """True when stage a0 has something to do: a brief field the brief leaves empty, and a prompt,
    a document or research to read it from. A complete brief runs no intake call."""
    return bool(intake.gap_report(inp)["brief_fields"]) and bool(inp.prompt_text.strip() or inp.docs or inp.has_research())


def _slug(name: str) -> str:
    """A criterion's file stem: lower-case words joined by ``_``, for ``d_<criterion>.json``. A name whose stem is over 40 characters
    is cut to 32 and given an 8-character hash of the whole stem, so two long names that share their first 40 characters never share a file;
    a stem of 40 or fewer is unchanged (recorded files keep their names)."""
    full = re.sub(r"[^a-z0-9]+", "_", str(name).lower()).strip("_")
    if len(full) <= 40:
        return full or "criterion"
    return full[:31].rstrip("_") + "_" + hashlib.sha1(full.encode()).hexdigest()[:8]


def _criterion_answers(a, inp, st: dict, profile: dict, rep: dict) -> None:
    """The per-criterion answer step (a deck type whose spine holds ``criterion_answer``: the tender response): for each scored
    criterion of stage a, with its word budget from its weight (assemble.criterion_budgets), read the recorded ``d_<criterion>.json``;
    with none recorded and no --live that criterion is skipped quietly (``skipped: no recorded output``), so every older stage directory
    rebuilds as before. With --live one call (stages.criterion_answer) is made and recorded first. The answers go to ``st['d_criteria']``,
    where the assembler derives the deck's answer slides from them; the report row says which were recorded, live or skipped."""
    scoring = (st.get("a") or {}).get("scoring") or []
    if "criterion_answer" not in profile["spine"] or not scoring or not profiles.runs(profile, "d"):
        return
    budgets = assemble.criterion_budgets(scoring)
    answers, rows, usages = [], {}, []
    for c in scoring:
        name = str(c.get("criterion") or "")
        if not name:
            continue
        p = a.stages / f"d_{_slug(name)}.json"
        if p.exists():
            obj = json.loads(p.read_text())
            rows[name] = {"source": "recorded", "produced_by": obj.get("produced_by"), "budget": budgets[name], **(obj.get("usage") or {})}
            if obj.get("usage"):
                usages.append(obj["usage"])   # a recorded call's tokens count in the stage's total too, so a recorded run is priced
        elif a.live:
            from . import stages
            obj, usage = stages.criterion_answer(inp, st, c, budgets[name], profile)
            obj["usage"] = usage
            p.write_text(json.dumps(obj, indent=1, ensure_ascii=False))
            rows[name] = {"source": "live", "budget": budgets[name], **usage}
            usages.append(usage)
        else:
            rows[name] = {"source": "skipped: no recorded output", "budget": budgets[name]}
            continue
        obj.setdefault("criterion", name)
        answers.append(obj)
    if answers:
        st["d_criteria"] = {"stage": "d_criteria", "produced_by": "; ".join(sorted({str(x.get("produced_by")) for x in answers})), "answers": answers}
    got = [r["source"] for r in rows.values()]
    rep["stages"]["d_criteria"] = {"source": "skipped: no recorded output" if not answers else "recorded" if all(g == "recorded" for g in got if not g.startswith("skipped")) else "live",
                                   "criteria": len(rows), "answered": len(answers), "per_criterion": rows}
    if usages:   # the calls' tokens and dollars, recorded or live, count in the run's total (the per-criterion rows keep their own)
        from . import stages
        rep["stages"]["d_criteria"].update(stages._sum(usages))


#: Package 03 (calls that survive): the optional steps. One that still has no usable reply after its call's retries (stages._call: a transport
#: retry on the same model, a same-prompt retry, a repair call) is skipped: the deck is finished without it and report.json says so, in words.
SKIP_WORDS = {
    "insight_judge": "The insight check got no answer after retrying, so the deck uses the writer's chosen insight, unchecked.",
    "insight_retry": "The storyline rewrite after the insight check got no answer after retrying, so the first storyline stands.",
    "v": "The graphic choice got no answer after retrying, so each slide's graphic follows the keyword rules.",
    "fit": "The check that each headline's evidence holds it up got no answer after retrying, so headlines were not narrowed to their evidence.",
    "e": "Copy tightening got no answer after retrying, so long slides keep their full wording.",
    "red_team": "The skeptical buyer's read got no answer after retrying, so the deck has no objections from it.",
}
V_CAP_WORDS = "The deck reached its spending limit before the graphic choice, so each slide's graphic follows the keyword rules."
#: Where the skips are kept, in the stages folder: a later segment or a rebuild (a render retry, a Review action) reads the skip and makes no
#: call, so the deck does not change under the person. Its top-level usage is what the failed tries spent (the cost cap reads it, run_state.spent).
SKIPPED_FILE = "skipped.json"
_CORE = ("a_requirements.json", "b_storyline.json", "c_territories.json", "d_idea.json", "i_investor.json")
#: The stage files each optional step reads: a skip stands only while they are byte for byte what it was skipped on (a gate retry re-runs it).
SKIP_DEPS = {"v": _CORE + ("fit.json", "e_copy.json"), "insight_judge": ("b_storyline.json",), "insight_retry": ("b_storyline.json",), "fit": _CORE,
             "e": _CORE + ("fit.json",), "red_team": _CORE + ("fit.json", "e_copy.json")}


def _no_reply(e: BaseException) -> bool:
    """The model layer's 'no usable reply after the retries' (brief_llm.NoClaudeAvailable), never a cost-cap stop or another error."""
    L = sys.modules.get("brief_llm")
    return bool(L) and isinstance(e, getattr(L, "NoClaudeAvailable", ()))


def _skip_key(stages_dir: Path, step: str) -> str:
    h = hashlib.sha256()
    for fn in SKIP_DEPS[step]:
        p = stages_dir / fn
        h.update(fn.encode() + b"\0" + (p.read_bytes() if p.exists() else b"-") + b"\0")
    return h.hexdigest()[:16]


def _graphics_pick(a, deck: dict, profile, rep: dict) -> None:
    """Stage v (deck-looks, owner 10 Dec 2026): the graphic and the animation of each presented slide, chosen by Claude (Haiku) from the
    slide's words and drawn by code (deck/designed.py). Recorded as v_graphics.json and reused while the slides' words are the same (its
    ``slides_sha``); called only with --live and spec.GRAPHICS_PICK; a reply with no usable answer is a skip (_optional), and every entry
    that fails designed.check_pick is dropped, so those slides keep the keyword rules. Its cost is in the run's usage like any stage."""
    from . import designed   # noqa: PLC0415
    if not (spec.GRAPHICS and spec.GRAPHICS_PICK):
        return   # off: no row, the report is as before
    sha = hashlib.sha256(json.dumps(designed.pick_slides(deck), sort_keys=True, ensure_ascii=False).encode()).hexdigest()[:16]
    fp = a.stages / designed.PICK_FILE
    got = json.loads(fp.read_text()) if fp.exists() else None
    # a build that asked the model for none of its content (a render-only retry, Update the files, a rebuild on recorded stages) never
    # asks for the graphics either: the recorded pick stands while the slides' words are the same, and the keyword rules apply otherwise
    # (a report with no stage rows yet, as a caller that runs stage v alone gives, says nothing either way: the call is made)
    rows = {k: row for k, row in (rep.get("stages") or {}).items() if k != "v" and isinstance(row, dict)}
    asked = not rows or any(row.get("source") == "live" for row in rows.values())
    if got and got.get("slides_sha") == sha:
        rep["stages"]["v"] = {"source": "recorded", "produced_by": got.get("produced_by"), **(got.get("usage") or {})}
    elif a.live and asked:
        from . import stages   # noqa: PLC0415
        try:
            res = _optional(a, rep, "v", lambda: stages.graphics_pick(deck, profile))
        except Exception as e:   # noqa: BLE001  an optional design step never stops a build: only a stop (cost cap, deadline, the person) goes up
            capped = type(e).__name__ == "Refused" and getattr(e, "kind", None) == "cost_cap"
            if type(e).__name__ in ("Refused", "CapReached") and not capped:
                raise   # a stop (the deadline, the person) goes up
            # the deck's words are written and paid for: a graphics choice the spending limit refuses is a skip, not a failed deck
            why = V_CAP_WORDS if capped else SKIP_WORDS["v"]
            print(f"[!] v skipped: {type(e).__name__}: {str(e)[:200]}", file=sys.stderr)
            rep["stages"]["v"] = {"source": "skipped: failed", "reason": why, "error": f"{type(e).__name__}: {str(e)[:200]}"}
            rep["skipped"] = [x for x in rep.get("skipped", []) if x.get("stage") != "v"] + [{"stage": "v", "reason": why}]
            return
        if not res:
            return
        got, usage = res
        got.update(usage=usage, slides_sha=sha)
        fp.write_text(json.dumps(got, indent=1, ensure_ascii=False))
        rep["stages"]["v"] = {"source": "live", **usage}
    else:
        return   # an offline build with no recording: the keyword rules, no row
    picks = designed.check_pick({"slides": got.get("slides") or []}, deck)
    rep["stages"]["v"]["applied"] = designed.apply_pick(deck, picks)


def _optional(a, rep: dict, step: str, call):
    """Run an optional step's model call. A skip recorded on the same inputs stands (no call); a call with no usable reply after its retries
    is recorded as skipped (report row ``source: skipped: ...``, ``reason`` in words, ``rep['skipped']``) and None is returned."""
    path = a.stages / SKIPPED_FILE
    rec = (json.loads(path.read_text()) if path.exists() else None) or {}
    key = _skip_key(a.stages, step)
    held = (rec.get("steps") or {}).get(step)
    usage = {}
    if not (held and held.get("key") == key):
        try:
            return call()
        except Exception as e:   # noqa: BLE001  (only a no-reply is a skip: everything else, the cost cap above all, goes on up)
            if not _no_reply(e):
                raise
            usage = dict(getattr(e, "usage", None) or {})
            held = {"key": key, "reason": SKIP_WORDS[step], "error": str(e)[:300], "at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())}
            rec.setdefault("steps", {})[step] = held
            spent = float((rec.get("usage") or {}).get("usd") or 0) + float(usage.get("usd") or 0)
            rec["usage"] = {"usd": round(spent, 4)}
            path.write_text(json.dumps(rec, indent=1, ensure_ascii=False))
            print(f"[!] {step} skipped: {held['error']}", file=sys.stderr)
    rep["stages"][step] = {**usage, "source": "skipped: no answer after retries", "reason": held["reason"]}
    rep["skipped"] = [x for x in rep.get("skipped", []) if x.get("stage") != step] + [{"stage": step, "reason": held["reason"]}]
    return None


def _errors_to_needs(deck: dict, findings: list) -> int:
    """Each validation error that is not a number check (GATE_CHECKS) goes on meta.needs_you as a ``check`` item: the slide's title and the
    check's message. A criteria_map error a criterion line already names is not said twice. Returns how many were added."""
    from .pitch_ready import add_needs   # noqa: PLC0415
    named = " ".join(x.get("text", "") for x in (deck.get("meta") or {}).get("needs_you") or [] if x.get("kind") == "criterion")
    n = 0
    for f in findings:
        if f.get("level") != "error" or f.get("check") in GATE_CHECKS or f.get("check") in validate.LEAN_CHECKS:   # lean: one line a slide (lean_cap)
            continue
        crit = re.search(r"'([^']+)'", str(f.get("message") or "")) if f["check"] == "criteria_map" else None
        if crit and f"\u201c{crit.group(1)}\u201d" in named:
            continue
        sl = (deck.get("slides") or {}).get(f.get("slide")) or {}
        where = str(sl.get("title") or "").strip()
        n += add_needs(deck, "check", (f"{where}: " if where else "") + plain_message(f, sl), f.get("slide") if sl else None,
                       check=f["check"])
    return n


def plain_message(f: dict, sl: dict | None = None) -> str:
    """A check's message as the needs list and the working notes say it (UAT G6 113: 'budget 40 for real_question'): a word budget in a
    sentence, and a slide type's id in words ('a real question slide')."""
    from . import lean_cap   # noqa: PLC0415
    msg = str(f.get("message") or f.get("check") or "")
    m = re.match(r"(\d+) words on screen, budget (\d+) for (\w+)", msg) if f.get("check") == "word_budget" else None
    if m:
        return f"{m.group(1)} words on screen, where {lean_cap._type_name(m.group(3))} holds about {m.group(2)}. Cut some, or move them to the notes"
    return re.sub(r"\b(" + "|".join(sorted((t for t in spec.SLIDE_TYPES if "_" in t), key=len, reverse=True)) + r")\b",
                  lambda x: x.group(1).replace("_", " "), msg)


COVERAGE_FILE, NOTES_FILE = "coverage.json", "working_notes.md"


def unlisted_slides(deck: dict, need: list) -> list:
    """A slide still waiting for a person (status needs_human) that no needs-you item names, as one: an investor deck keeps no needs-you
    list, so its working notes said 'Nothing' under a Team slide 'to be filled in by the founders' (UAT 2026-12-10, Fenwick Labs)."""
    named = {x.get("slide") for x in need if isinstance(x, dict) and x.get("slide")}
    slides = deck.get("slides") or {}
    from .pitch_ready import fill_head   # noqa: PLC0415
    return [{"kind": "slide", "slide": sid, "text": f"{fill_head(slides[sid])}: {slides[sid]['supply_ask']}" if slides[sid].get("supply_ask") else
             f"{str(slides[sid].get('title') or sid).rstrip('.')}: a person writes or supplies this slide"}
            for sid in deck.get("order") or [] if isinstance(slides.get(sid), dict) and slides[sid].get("status") == "needs_human" and sid not in named]


def working_notes(deck: dict, findings: list | None = None) -> str:
    """working_notes.md: the agency's own page beside the deck (never sent): every item on meta.needs_you and every requirement no presented
    slide answers, in plain words; and what the checks found on slides held in the reserve (``findings``: validation.json), which the
    document never carries (run_state.doc_issues): a person reads them here before asking for one of those slides."""
    m = deck.get("meta") or {}
    cov = (m.get("requirement_coverage") or {}).get("rows") or []
    need = [x for x in m.get("needs_you") or [] if isinstance(x, dict) and not (cov and x.get("kind") == "requirement")]   # those are listed below
    need += unlisted_slides(deck, need)
    open_ = [r for r in cov if r["status"] in ("unanswered", "held")]
    head = " · ".join(str(x) for x in (m.get("client"), m.get("project")) if str(x or "").strip() and not str(x).startswith("["))
    lines = [f"# Working notes{': ' + head if head else ''}", "", "For the team, not the client: what the deck still needs before it is sent.", ""]
    if (m.get("present") or {}).get("short"):   # UAT G6 34: fewer slides than the person asked for, and why
        lines += ["## Length", "", str(m["present"]["short"]), ""]
    crit = [x for x in need if x.get("kind") == "criterion"]
    if crit:   # owner decision 3: the deck is not held back for it, but nobody should send it without knowing
        lines += [f"## Scored criteria with no answer yet ({len(crit)})", "",
                  "The buyer scores these and no presented slide answers them: the deck can go, but each scores as missing until it is filled.", ""]
        lines += [f"- {x['text']}" for x in crit] + [""]
    lines += [f"## What needs you ({len(need)})", ""] + ([f"- {x['text']}" for x in need] or ["- Nothing."]) + [""]
    if cov:
        n_ans = sum(1 for r in cov if r["status"] == "answered")
        lines += [f"## Requirements no presented slide answers ({len(open_)})", ""]
        # UAT RT3: the requirement in words ('Audience: …'), never its raw id ('R4 (audience)'); a held title's own full stop is not doubled
        lines += [f"- {str(r['kind'] or 'requirement').replace('_', ' ').capitalize()}: {str(r['text']).strip()}" + (f" {r['why']}" if r.get("why") else
                  f" Held in the reserve: {', '.join(str(h['title']).strip().rstrip('.') for h in r['held_in'])}." if r.get("held_in") else "")
                  for r in open_] or ["- None."]
        lines += ["", f"{n_ans} of {sum(1 for r in cov if r['status'] != 'rule')} requirements are answered on a presented slide. "
                      + ("The coverage table is built behind the story." if (m.get("requirement_coverage") or {}).get("table") else
                         "Ask for the coverage table to build it."), ""]
    held = {it["id"]: it for it in deck.get("reserve") or [] if isinstance(it, dict) and it.get("id")}
    on_held = [f for f in findings or [] if isinstance(f, dict) and f.get("slide") in held]
    if on_held:
        lines += [f"## Checks on slides held in the reserve ({len(on_held)})", "",
                  "Not in the presented deck, so not on the Review: fix these when you ask for the slide.", ""]
        lines += [f"- {str(held[f['slide']].get('title') or 'A slide held back').rstrip('.')}: {plain_check(f.get('message') or f.get('check'))}" for f in on_held] + [""]
    return "\n".join(lines)


_FACT_KEYED = re.compile(r"\bf_[A-Z0-9]{6,}\s*\(([A-Za-z0-9_.]+)\)")
_FINDING_ID = re.compile(r"\bfi_[A-Za-z0-9_]{4,}")
_FACT_ID = re.compile(r"\bf_[A-Z0-9]{6,}\b")


def plain_check(msg) -> str:
    """A check's message for the working notes, in words a person reads (UAT G5, 113: 'f_TWNEGAPD22JN (consumer.x_gen_z_consideration.coca_cola)'
    and 'fi_ask_ask_01M9G64T68GB55002' in the downloaded notes): a research fact by what it is about, a finding as a research finding, the
    build's 'ref' as a source. Nothing else is reworded."""
    t = str(msg or "")

    def about(m) -> str:
        segs = [x for x in m.group(1).split(".")[1:] if x] or m.group(1).split(".")
        ws = [re.sub(r"^x_", "", x).replace("_", " ").strip() for x in segs]
        return "the research figure on " + ", ".join(w for w in ws if w)
    t = _FACT_KEYED.sub(about, t)
    t = _FINDING_ID.sub("a research finding", t)
    t = _FACT_ID.sub("a research figure", t)
    t = re.sub(r"\bcited by no ref\b", "cited by no source", t)
    return t


def _write_working_files(out: Path, deck: dict, findings: list | None = None) -> None:
    """coverage.json and working_notes.md beside deck.json under the reserve rule (pitch_ready.reserve_rule); an earlier build's are removed
    otherwise, so they are always this deck's."""
    m = deck.get("meta") or {}
    if isinstance(m.get("present"), dict):
        cov = m.get("requirement_coverage") or {"rows": []}
        rows = cov.get("rows") or []
        (out / COVERAGE_FILE).write_text(json.dumps({**cov, "answered": sum(1 for r in rows if r["status"] == "answered"),
                                                     "open": sum(1 for r in rows if r["status"] in ("unanswered", "held"))}, indent=1, ensure_ascii=False))
        (out / NOTES_FILE).write_text(working_notes(deck, findings))
        return
    for fn in (COVERAGE_FILE, NOTES_FILE):
        (out / fn).unlink(missing_ok=True)


def _hold_unplaced_in_coverage(deck: dict, needs: list) -> None:
    """A message requirement whose line no slide carries is not 'answered' just because a slide cites the requirement: coverage.json lists it
    as held (with its line), so the open count and working_notes.md show it beside the needs-you item."""
    cov = (deck.get("meta") or {}).get("requirement_coverage")
    if not isinstance(cov, dict):
        return
    by = {n["req"]: n for n in needs}
    for row in cov.get("rows") or []:
        n = by.get(row.get("id"))
        if n and row.get("status") != "held":
            row["status"] = "held"
            row["line"] = n["line"]
            row["slides"] = []


#: deck-carry: the line the idea slide's speaker notes take for the brief messages no line of the work carries yet.
UNCARRIED_NOTE = "Not carried by a line of the work yet (write one, or agree with the client it can go):"


def _honest_messages(deck: dict, needs: list) -> list:
    """deck-carry (owner, 2026-12-10): a brief message no line of the work carries is never claimed as covered. One a presented slide says in
    the brief's own words (validate.message_said: the reasons to believe on the proposition) is carried there and leaves the list; each other
    leaves every slide's requirement list (so the trace no longer says the proposition or the idea carries it) and is named in the idea
    slide's speaker notes, beside its needs-a-person line. Returns the needs that stand."""
    if not needs:
        return needs
    flat = validate.presented_text(deck)
    reqs = deck.get("requirements") or {}
    keep = [n for n in needs if not validate.message_said(reqs.get(n["req"]) or {}, flat)]
    gone = {n["req"] for n in keep}
    if gone:   # the validator reads it: a held message is named for a person, not answered by a slide
        deck.setdefault("meta", {})["messages_held"] = sorted(gone)
    for sid in deck.get("order") or []:
        sl = deck["slides"][sid]
        if gone & set(sl.get("requirements") or []):
            sl["requirements"] = [r for r in sl["requirements"] if r not in gone]
    idea = next((deck["slides"][x] for x in validate.presented(deck) if deck["slides"][x]["type"] == "idea"), None)
    if idea is not None and keep:
        lines = [f"- {n['req']}: {' '.join(str((reqs.get(n['req']) or {}).get('text') or '').split())}" for n in keep]
        idea["notes"] = "\n\n".join(x for x in [str(idea.get("notes") or "").strip(), UNCARRIED_NOTE + "\n" + "\n".join(lines)] if x)
    return keep


def _unplaced_needs(st: dict) -> list:
    """Package 19 (the message-carry pass): each message requirement whose line no work in stage d carries (stages.unplaced_messages, which
    stage d already asked again for once when it was written live), as ``{req, line, text}`` with the needs-a-person line in agency words.
    Read from stage d itself, so an older recording that predates the pass says so too. Empty when every line is carried or there is no d."""
    from . import stages   # noqa: PLC0415
    out = []
    for g in stages.unplaced_messages(st.get("d"), (st.get("a") or {}).get("requirements")):
        what = " ".join(g["text"].split())
        what = what if len(what) <= 100 else what[:100].rsplit(" ", 1)[0].rstrip(",;:") + "\u2026"
        # UAT G5 (113): it said 'Held: brief message r10 (...)': the requirement's id is the build's, the person reads the message itself
        text = (f"Held: the brief's message \u201c{what}\u201d: no slide carries its line \u201c{g['line']}\u201d; give it to a piece of work, or agree with "
                "the client it can go" if g["line"] else
                f"Held: the brief's message \u201c{what}\u201d: no line of the work carries it; write one for a piece of work, or agree with the client it can go")
        out.append({"req": g["req"], "line": g["line"], "text": text})
    return out


def _judge_insight(a, inp, st: dict, profile: dict, rep: dict) -> None:
    """The insight judge step: when stage b wrote insight candidates, read the recorded ``insight_judge.json`` into ``st``.
    With none recorded and no --live the step is skipped quietly (``skipped: no recorded output``) and the deck is built
    with the writer's choice. With --live the judge runs once (stages.insight_judge) and its output is recorded; when every
    candidate fails and stage b was itself live this run, stage b is re-run ONCE with the judge's reasons, its candidates
    judged again, and the retry is logged in ``b['insight_retry']``. A deck whose stage b has no candidates runs nothing and
    adds no row to the report, so an old recorded stage directory is reported as it always was."""
    from . import stages
    if not assemble.valid_candidates(st.get("b") or {}) or not profiles.runs(profile, "b"):
        return
    contest = False
    if (st.get("b") or {}).get("sourced") and not st["b"].get("fresh"):   # deck-simple-plan: the insight is the brief's and the research's, reviewed there; no Opus retry
        contest = any(str(c.get("from") or "").lower() == "ideation" for c in assemble.valid_candidates(st["b"]))
        if not contest:   # deck-carry fix 2: with an Ideation insight in the running, the blind judge reads every candidate and its evidence
            rep["stages"]["insight_judge"] = {"source": "skipped: the storyline was taken from the brief and the research (sourced)"}
            return
    jp, bp = a.stages / "insight_judge.json", a.stages / STAGE_FILES["b"]

    def live_judge():
        """Judge the current candidates, record the output, and return its report row."""
        obj, usage = stages.insight_judge(st, profile, inp)
        obj["usage"] = usage
        jp.write_text(json.dumps(obj, indent=1, ensure_ascii=False))
        st["insight_judge"] = obj
        return {"source": "live", **usage}

    b_live = (rep["stages"].get("b") or {}).get("source") == "live"
    if jp.exists() and not b_live and _keep_cached(a, "insight_judge", jp, rep):   # verdicts are keyed by candidate id: a recorded file never describes candidates written this run
        st["insight_judge"] = json.loads(jp.read_text())
        rep["stages"]["insight_judge"] = {"source": "recorded", "produced_by": st["insight_judge"].get("produced_by"), **(st["insight_judge"].get("usage") or {})}
        return
    if not a.live:
        rep["stages"]["insight_judge"] = {"source": "skipped: no recorded output"}
        return
    row = _optional(a, rep, "insight_judge", live_judge)   # package 03: no answer after retries, the writer's pick stands, said so
    if row is None:
        return
    rep["stages"]["insight_judge"] = row
    verdicts = assemble.judge_verdicts(st["insight_judge"])
    if contest and verdicts and not any(v["pass"] for v in verdicts.values()):   # a sourced storyline is never rewritten: the sources' pick stands, unchecked
        st.pop("insight_judge", None)
        jp.unlink(missing_ok=True)
        rep["stages"]["insight_judge"] = {**row, "note": "no candidate passed: the storyline's own pick stands (sourced, never rewritten)"}
        return
    if verdicts and not any(v["pass"] for v in verdicts.values()) and (rep["stages"].get("b") or {}).get("source") == "live" and not st["b"].get("insight_retry"):
        reasons = [f"{i}: {v['reason'] or ', '.join(v['failed'])}" for i, v in verdicts.items()]
        first = [str(c["id"]) for c in assemble.valid_candidates(st["b"])]
        got = _optional(a, rep, "insight_retry", lambda: stages.storyline(inp, st, profile, retry_reasons=reasons))
        if not got:   # the first storyline and its verdicts stand
            return
        st["b"], usage = got
        st["b"].update(usage=usage, insight_retry={"reasons": reasons, "first_candidates": first})   # a logged decision, bounded to one
        bp.write_text(json.dumps(st["b"], indent=1, ensure_ascii=False))
        rep["stages"]["insight_retry"] = {"source": "live", **usage}
        row = _optional(a, rep, "insight_judge", live_judge)
        if row is None:   # the verdicts on file judged the first candidates, not these: never kept beside them
            jp.unlink(missing_ok=True)
            st.pop("insight_judge", None)
            return
        rep["stages"]["insight_judge"] = row


def _follow_judge(a, st: dict, rep: dict) -> None:
    """When stage b was written live this run and the judge's first passing candidate is not the writer's pick, make it the
    insight stages c and d are written against: ``insight.chosen_candidate_id`` becomes the judge's, the writer's own pick is
    kept as ``insight.writer_chosen_candidate_id`` (assemble reads it back), and stage b is re-recorded. A recorded stage b is
    never rewritten, and nothing happens without a passing candidate."""
    b = st.get("b") or {}
    if (rep["stages"].get("b") or {}).get("source") != "live" or not st.get("insight_judge"):
        return
    passing = assemble.passing_ids(b, st["insight_judge"])
    ins = b.setdefault("insight", {})
    writer = str(ins.get("writer_chosen_candidate_id") or ins.get("chosen_candidate_id") or "")
    if passing and passing[0] != str(ins.get("chosen_candidate_id") or ""):
        ins.update(writer_chosen_candidate_id=writer, chosen_candidate_id=passing[0])
        (a.stages / STAGE_FILES["b"]).write_text(json.dumps(b, indent=1, ensure_ascii=False))


def _red_team(a, deck: dict, inp, profile: dict, rep: dict) -> None:
    """The red-team step, after stage e on the finished deck: read the recorded ``red_team.json``; with none recorded and no
    --live it is skipped quietly (``skipped: no recorded output``) and the deck is untouched. With --live one Sonnet call
    (stages.red_team) is made and recorded first. The objections go to ``deck.meta.red_team`` and each is a decision in
    ``report.json`` (``decisions``), applied by assemble.apply_red_team only when safe. The report carries a cost note."""
    rp = a.stages / "red_team.json"
    if rp.exists() and _keep_cached(a, "red_team", rp, rep):
        rt = json.loads(rp.read_text())
        row = {"source": "recorded", "produced_by": rt.get("produced_by"), **(rt.get("usage") or {})}
    elif a.live:
        from . import stages
        got = _optional(a, rep, "red_team", lambda: stages.red_team(deck, inp, profile))   # package 03: no answer after retries, a skipped line
        if not got:
            return
        rt, usage = got
        rt["usage"] = usage
        rp.write_text(json.dumps(rt, indent=1, ensure_ascii=False))
        row = {"source": "live", **usage}
    else:
        rep["stages"]["red_team"] = {"source": "skipped: no recorded output"}
        return
    decisions = assemble.apply_red_team(deck, rt)
    row.update(objections=len(decisions), applied=sum(d["applied"] for d in decisions),
               cost_note="one Sonnet call on the finished deck; the plan's budget is under $1.75 a deck in all")
    rep["stages"]["red_team"] = row
    rep["decisions"] = [*rep.get("decisions", []), *decisions]


def _picture_style(a, deck_ctx, client: str):
    """The Style Pack the picture step prompts with: the --style folder or the document's pack, else the built-in default. A pack that cannot be read
    is not used (the deck's ``style_hold`` holds every slot and says why)."""
    from visuals import style as vstyle   # noqa: PLC0415
    src = a.style or (deck_ctx or {}).get("pack")
    try:
        if src:
            return vstyle.load(*src, forbid=[client]) if isinstance(src, tuple) else vstyle.load(src, forbid=[client])
    except (vstyle.StyleError, OSError):
        pass
    return vstyle.load(None)


def _brand_examples(deck_ctx: dict | None, placeable: bool = True) -> list:
    """The Brand Clan's example picture files (inputs.brand_clan_copy ``_example_files``; I-1), only those a placeable right was stated for
    unless ``placeable`` is False, or []."""
    b = (deck_ctx or {}).get("brand")
    exs = b.get("_example_files") if isinstance(b, dict) else None
    return [x for x in exs or [] if not placeable or x.get("rights") in images.BRAND_PLACEABLE]


def _brand_upstream(a, deck_ctx: dict | None) -> dict | None:
    """``--brand-upstream FILE`` (JSON ``{id, version?, data, logos, examples?}``, the engine server's way: the middleware sends the Brand Clan
    the deck wears, with its logo files and its example pictures (I-1) in base64): the deck context the look reads, as ``--deck`` gives it (inputs.brand_clan_copy). A ``--deck``
    wins. Acceptance A60: never sent before, so a deck whose Start said it wore the client's Brand Clan was built in the default look."""
    if not getattr(a, "brand_upstream", None) or getattr(a, "deck", None):
        return deck_ctx
    try:
        raw = json.loads(a.brand_upstream.read_text())
        ok = isinstance(raw, dict) and isinstance(raw.get("id"), str) and raw["id"] and isinstance(raw.get("data"), dict)
    except (OSError, ValueError):
        ok = False
    if not ok:
        raise SystemExit("refused: --brand-upstream must be a JSON file {id, data, logos}: the Brand Clan's document id, its data and its logo files")
    import base64   # noqa: PLC0415
    logos = raw.get("logos") if isinstance(raw.get("logos"), dict) else {}
    examples = raw.get("examples") if isinstance(raw.get("examples"), dict) else {}   # I-1: the example pictures, keyed and encoded as the logos

    def reader(files: dict):
        def read(entry: str):
            try:
                return base64.b64decode(files[entry], validate=True) if isinstance(files.get(entry), str) else None
            except ValueError:
                return None
        return read
    return {**(deck_ctx or {}), "brand": inputs.brand_clan_copy(raw["id"], raw["data"], reader(logos), reader(examples))}


def _sourced_setup(a, inp, kind: str, profile: dict, terr_up, rep: dict) -> bool:
    """deck-simple-plan: whether this run plans from its sources (sourced.applies). For such a run, or one whose recorded stage b was planned
    so, ``a.sourced_extras`` keeps the carried brief, whose barrier, objection, media roles, measurement and job become citable brief fields
    once stage a is read (every segment adds them at the same point, so stage a's requirements are today's)."""
    from . import sourced   # noqa: PLC0415
    on = sourced.applies(a.live, kind, profile, inp, terr_up)
    b = a.stages / STAGE_FILES["b"]
    try:
        was = b.exists() and bool(json.loads(b.read_text()).get("sourced"))
    except (OSError, ValueError):
        was = False
    if on or was:
        raw = None
        if getattr(a, "brief_upstream", None):
            try:
                raw = (json.loads(a.brief_upstream.read_text()) or {}).get("data")
            except (OSError, ValueError):
                raw = None
        a.sourced_extras = raw if isinstance(raw, dict) else {}   # added after stage a reads the brief (its requirements stay as today's)
        rep["sourced"] = {"on": True}
    return on


def _fresh_changed(a, rep: dict) -> list:
    """deck-simple-plan (PR 434 review): the parts to write fresh are not in the run key, so a run asked for other fresh parts than its recorded
    plan was made with keeps its folder. Only what the choice decides is dropped: the plan (stage b and its companions, the source map), stage d
    and the final step's files; the intake, stage a and the territories stay recorded and are not paid for again. A storyline a person edited
    is never dropped: stage d and the final step are, and the report says the storyline was kept. Returns the files dropped."""
    from . import gate_edit, sourced   # noqa: PLC0415
    mp = a.stages / sourced.MAP_FILE
    if not mp.exists():
        return []
    try:
        had = sourced.check_fresh(json.loads(mp.read_text()).get("fresh") or [])
    except ValueError:
        had = None
    want = sourced.check_fresh([x.strip() for x in (getattr(a, "fresh", "") or "").split(",") if x.strip()])
    if had == want:
        return []
    bp = a.stages / gate_edit.STAGE_FILE["b"]
    try:
        person = bool(json.loads(bp.read_text()).get("person")) if bp.exists() else False
    except ValueError:
        person = False
    names = ([] if person else [gate_edit.STAGE_FILE["b"], *gate_edit.COMPANIONS["b"], sourced.MAP_FILE]) + gate_edit.downstream("c")
    gone = gate_edit._drop(a.stages, names)
    if person:   # the kept plan now stands for the new choice, or every later segment would see a change and drop stage d again
        m = json.loads(mp.read_text())
        mp.write_text(json.dumps({**m, "fresh": want}, indent=1, ensure_ascii=False))
    rep["fresh_change"] = {"was": had, "now": want, "dropped": gone, **({"storyline_kept": "a person edited it"} if person else {})}
    print(f"Write fresh changed ({had} -> {want}): {len(gone)} recorded file(s) dropped, the rest of the run is kept", file=sys.stderr)
    return gone


def _sourced_plan(a, inp, st: dict, profile: dict, terr_up, deck_ctx, rep: dict) -> None:
    """deck-simple-plan: stage c from the route (no model), the source map (no model), then stages b and d from ONE Sonnet call
    (sourced.fill). The fill's usage is kept on stage b only; c and d say they cost nothing of their own."""
    from . import sourced   # noqa: PLC0415
    zero = {"tokens_in": 0, "tokens_out": 0, "usd": 0, "secs": 0, "model": None}
    cp = a.stages / STAGE_FILES["c"]
    if cp.exists():
        st["c"] = json.loads(cp.read_text())
    else:
        try:
            st["c"] = from_territory.stage_c_from_document(*terr_up)
        except from_territory.FromTerritoryError as e:
            raise SystemExit(f"refused: {e}")
        st["c"]["usage"] = dict(zero)
        cp.write_text(json.dumps(st["c"], indent=1, ensure_ascii=False))
    smap = sourced.source_map(inp, st.get("a"), st["c"], terr_up, (deck_ctx or {}).get("brand"))
    fresh = sourced.check_fresh([x.strip() for x in (getattr(a, "fresh", "") or "").split(",") if x.strip()])
    smap["fresh"] = fresh
    b, d, usage = sourced.fill(inp, smap, st["c"], profile, fresh, st)
    (a.stages / sourced.MAP_FILE).write_text(json.dumps(smap, indent=1, ensure_ascii=False))
    b["usage"] = usage
    d["usage"] = {**zero, "with": "b_storyline (the same map-and-fill call)"}
    (a.stages / STAGE_FILES["d"]).write_text(json.dumps(d, indent=1, ensure_ascii=False))
    (a.stages / STAGE_FILES["b"]).write_text(json.dumps(b, indent=1, ensure_ascii=False))
    st["b"], st["d"] = b, d
    rep["stages"]["b"] = {"source": "sourced", **usage}


def _brief_extras(a, took_upstream: bool, prod_up) -> dict | None:
    """deck-carry: the carried brief whose barrier, objection, media roles, measurement and job become citable brief fields
    (sourced.add_brief_extras) on every deck type, not only on a sourced plan. Brief Maker writes them and the brief mapping
    (inputs.CLAN_FIELDS) does not read them, so a deck without a greenlit route (a brief-only pitch, a tender, credentials, an investor
    deck) wrote its own barrier, objection, channel roles and measurement as if the brief said nothing. The brief the deck was spun off
    from (``--brief-upstream``, when it was taken), else the full brief a carried Production project holds; its Internal only parts
    never come in. None when the deck carries neither (a ``--brief`` file, or the prompt alone). Unticking the brief on Start keeps it
    out: the middleware then never sends it."""
    raw = None
    if took_upstream:
        try:
            raw = (json.loads(a.brief_upstream.read_text()) or {}).get("data")
        except (OSError, ValueError, AttributeError):
            raw = None
    elif prod_up:
        full = inputs.carried_brief(prod_up[1])
        raw = full[1] if full else None
    return inputs.without_internal(raw) if isinstance(raw, dict) and raw else None


def _research_upstream(a, inp, rep: dict) -> None:
    """deck-carry G3: ``--research-upstream FILE`` (``{id, data}``, the Research document cut to its report and questions): its answered
    questions become findings, its confirm and not-researched lists open questions (inputs.apply_research_notes). Unticking Research on
    Start sends none."""
    if not getattr(a, "research_upstream", None):
        return
    try:
        raw = json.loads(a.research_upstream.read_text())
        ok = isinstance(raw, dict) and isinstance(raw.get("id"), str) and raw["id"] and isinstance(raw.get("data"), dict)
    except (OSError, ValueError):
        ok = False
    if not ok:
        raise SystemExit("refused: --research-upstream must be a JSON file {id, data}: the Research document's id, its report and its questions")
    got = inputs.apply_research_notes(inp, raw["id"], raw["data"])
    if any(got.values()):
        rep["research_notes"] = got


#: What the report and the Start page say when Ideation routes reach a deck type that does not use them (owner, 2026-12-10).
ROUTES_NOT_USED = "Routes are not used for this deck type"


def _carry_setup(inp, kind: str, profile: dict, terr_up, deck_ctx, rep: dict) -> None:
    """deck-carry (owner, 2026-12-10). G2: a deck whose type writes a storyline (stage b) is given the Ideation insights and checked quotes
    behind the routes sent (inputs.ideation_material). G1: a type that shows the routes without writing territories (credentials: an
    ``approach`` slide in its spine and no stage c) carries them as routes for that slide, with no model call. An investor deck uses no
    route: the report says so. G4: the worn Brand Clan's voice for stage d's copy lines (inputs.brand_voice)."""
    stages_run = profile.get("stages") or []
    if terr_up:
        if kind == "investor":
            rep["routes"] = {"used": False, "why": ROUTES_NOT_USED}
        else:
            ids, _, _ = from_territory.sent_ids(terr_up[1])
            live = [i for i in ids if any(isinstance(t, dict) and t.get("id") == i and t.get("status") != "killed" for t in terr_up[1].get("territories") or [])]
            if "b" in stages_run:
                inp.ideation = inputs.ideation_material(terr_up[1], live, inp)
                if inp.ideation:
                    inp.coverage["ideation"] = {"insights": len(inp.ideation.get("insights") or []), "quotes": len(inp.ideation.get("quotes") or [])}
            if "c" not in stages_run and "approach" in (profile.get("spine") or []):
                try:
                    inp.carried_routes = from_territory.stage_c_from_document(*terr_up)
                except from_territory.FromTerritoryError:
                    inp.carried_routes = None
            elif "c" not in stages_run:
                rep["routes"] = {"used": False, "why": ROUTES_NOT_USED}
    if kind != "investor" and "d" in stages_run:
        inp.brand_voice = inputs.brand_voice((deck_ctx or {}).get("brand"))


def _brief_upstream(a, inp) -> bool:
    """``--brief-upstream FILE`` (JSON ``{id, data}``, the engine server's way: the middleware sends the brief the deck was spun off from): the
    deck builds from its fields (inputs.apply_upstream_brief), with the carried decision chain's marks. A ``--brief`` or ``--deck`` wins. UAT
    round 4 L2: never sent before, so a brief-only deck built from an empty brief. Returns whether the brief was taken."""
    if not getattr(a, "brief_upstream", None) or getattr(a, "brief", None) or getattr(a, "deck", None):
        return False
    try:
        raw = json.loads(a.brief_upstream.read_text())
        got = (str(raw["id"]), raw["data"]) if isinstance(raw, dict) and isinstance(raw.get("data"), dict) and raw.get("id") else None
    except (OSError, ValueError, KeyError):
        got = None
    if got is None:
        raise SystemExit("refused: --brief-upstream must be a JSON file {id, data}: the brief's document id and its data")
    chain = None
    if getattr(a, "members", None):
        try:
            m = json.loads(a.members.read_text())
            chain = m.get("decisions") if isinstance(m, dict) else None
        except (OSError, ValueError):
            chain = None
    others = {}
    if getattr(a, "production_upstream", None):   # a mark the chain holds on the carried Production project is read there
        try:
            raw = json.loads(a.production_upstream.read_text())
            if isinstance(raw, dict) and raw.get("id") and isinstance(raw.get("data"), dict):
                others[str(raw["id"])] = raw["data"]
        except (OSError, ValueError):
            pass   # _production_upstream refuses a bad file with its own message
    return inputs.apply_upstream_brief(inp, got[0], got[1], chain if isinstance(chain, list) else None, others)


def _production_upstream(a, inp, deck_ctx) -> tuple | None:
    """``(source document id, data)`` of the Production project this deck was spun off from, or None: from ``--production-upstream FILE`` (the
    engine server's way: the middleware sends the carried data) or from the Deck document's own ``data.upstream`` (``--deck``). With no brief
    of its own the deck takes the one the project carries (inputs.apply_production_brief). An explicit ``--production`` wins over both."""
    got = None
    if a.production_upstream:
        try:
            raw = json.loads(a.production_upstream.read_text())
            got = (str(raw["id"]), raw["data"]) if isinstance(raw, dict) and isinstance(raw.get("data"), dict) and raw.get("id") else None
        except (OSError, ValueError, KeyError):
            got = None
        if got is None:
            raise SystemExit("refused: --production-upstream must be a JSON file {id, data}: the Production project's document id and its data")
        inputs.apply_production_brief(inp, *got)
    elif (deck_ctx or {}).get("production"):
        got = deck_ctx["production"]
    doc = None
    try:   # what the project's finals are, for the idea stage: a deck of a Production project shows its pictures and no film
        if isinstance(a.production, str):
            from . import prod_picker   # noqa: PLC0415
            doc = prod_picker.Source(Path(a.production).expanduser()).doc
        elif got:
            doc = from_production.carried({"upstream": {got[0]: got[1]}})[1]
        if doc:
            inp.production_visuals = from_production.finals_summary(doc)
    except Exception:   # noqa: BLE001  (a bad project is refused later, with its reason; here it only means no summary)
        inp.production_visuals = None
    return None if a.production else got


def _territories_upstream(a, deck_ctx) -> tuple | None:
    """``(source document id, data)`` of the Territories document this deck was spun off from, or None: from ``--territories-upstream FILE`` (the engine
    server's way: the middleware sends the carried data) or from the Deck document's own ``data.upstream`` (``--deck``). Its sent routes are stage c
    (territories-spinoff-out-deck); a stage c already recorded is never overwritten (the stage loop reads the file first)."""
    if a.territories_upstream:
        try:
            raw = json.loads(a.territories_upstream.read_text())
            got = (str(raw["id"]), raw["data"]) if isinstance(raw, dict) and from_territory.is_territories(raw.get("data")) and raw.get("id") else None
        except (OSError, ValueError, KeyError):
            got = None
        if got is None:
            raise SystemExit("refused: --territories-upstream must be a JSON file {id, data}: the Territories document's id and its data (routes, greenlit, crew)")
        return got
    return (deck_ctx or {}).get("territories")


def _add_marks(a, inp) -> None:
    """``--marks FILE`` adds to the marks the document carried (an empty list is a real answer: the marks are known). Applied once, at load. Neither the picture
    step nor the paid shorten request is held by a mark any more (owner, 26 Nov 2026: Confidential keeps a part out of Napkin's own knowledge only)."""
    if a.marks:   # marks given by hand only ADD to the ones the document carried, and must be well formed
        raw = json.loads(a.marks.read_text())
        raw = raw.get("marks", raw) if isinstance(raw, dict) and "marks" in raw else raw
        if not (isinstance(raw, list) and all(isinstance(m, dict) and isinstance(m.get("text"), str) and m["text"].strip() and isinstance(m.get("path", ""), str) for m in raw)):
            raise SystemExit("refused: --marks must be a list of {path, text, kind} objects, each with non-empty text (an empty list adds nothing)")
        inp.marks = (inp.marks or []) + raw


def _picture_ledger(a, inp, deck: dict):
    """The deck's picture ledger and id (the cap's one count across builds)."""
    from visuals import jobs as vjobs   # noqa: PLC0415
    deck_id = a.deck_id or _deck_id(a, inp, deck)
    led = a.ledger or Path(os.environ.get("NAPKIN_DECK_LEDGER") or Path.home() / ".napkin" / "deck-images" / "ledger.jsonl")
    return vjobs.Ledger(led, deck_id), deck_id


def _picture_room(a, inp, deck: dict) -> tuple:
    """``(spent, cap, room)``: what this deck's pictures have spent, its cap, and whether one more gap-fill picture fits (deck-picture-controls:
    the spare fill may repeat a picture only when generation is off or capped out)."""
    from visuals import jobs as vjobs   # noqa: PLC0415
    ledger, _ = _picture_ledger(a, inp, deck)
    spent = vjobs.spent_usd(vjobs.load_manifest(a.images_cache or (a.stages / "images")), ledger)
    cap = pc.deck_cap(a.cap_usd, (_cap_raise(a, inp, deck) or {}).get("usd", 0.0))
    return spent, cap, pc.fill_model(cap - spent) is not None


def _picture_check(a, inp, deck: dict, pictures: str, ptypes, generate: str = "all") -> dict:
    """report.pictures for a build that placed no picture: the count of the places that want one (picture_controls.check), the deck's spend
    and cap read from its ledger, and the one line. Reads files only: no model, no Runway, no spend."""
    chk = pc.check(deck, pictures, ptypes, generate)
    spent, cap, _ = _picture_room(a, inp, deck)
    auto = a.images == "auto"
    out = {"slots": sum(1 for _ in images.image_slots(deck)), "drawn": len(images.drawn(deck, a.audience)), "held": [],
           "wanted": chk["wanted"], "distinct": chk["distinct"], "repeats": chk["repeats"], "short": chk["short"],
           "made": chk["by_source"].get("generated", 0), "spent_usd": round(spent, 2), "cap_usd": round(cap, 2), "auto": auto,
           "line": pc.line(chk, spent, cap, auto, drafts=not pc.has_final(deck))}
    _raise_fields(out, _cap_raise(a, inp, deck), spent, cap, chk.get("short"))
    return out


def _raise_fields(pics: dict, cap_raise: dict | None, spent: float, cap: float, short) -> None:
    """report.pictures' raise fields (deck-picture-rule, decision 14): ``cap_raise`` (who, when, from, to, or why it was refused) and its
    ``cap_raise_line``; ``raise_offer`` {from_usd, to_usd} when pictures stopped at the cap and the deck's one raise is unused."""
    if cap_raise:
        pics["cap_raise"] = cap_raise
        if pc.raise_line(cap_raise):
            pics["cap_raise_line"] = pc.raise_line(cap_raise)
    offer = pc.raise_offer(spent, cap, list(short or []), cap_raise)
    if offer:
        pics["raise_offer"] = offer


def _cap_raise(a, inp, deck: dict) -> dict | None:
    """deck-picture-rule (owner decisions 11 and 14): the deck's one recorded raise of its picture cap (``--cap-raise FILE``), settled once
    per build beside the spend ledger (picture_controls.settle_raise). None when the deck has none; refusals are said, never fatal."""
    if not hasattr(a, "_cap_raise"):
        ledger, deck_id = _picture_ledger(a, inp, deck)
        a._cap_raise = None
        if a.cap_raise_req is not None or pc.raises_path(ledger.path).exists():
            a._cap_raise = pc.settle_raise(pc.raises_path(ledger.path), deck_id, pc.deck_cap(a.cap_usd), a.cap_raise_req)
    return a._cap_raise


def _image_step(a, deck: dict, inp, terr: list, review: dict, wrapped: bool, deck_ctx, rep: dict, generate: str = "all", only=None,
                extra_refs=(), acts=(), store=None):
    """The picture step (deck-image-gen), between the placed pictures and the layout plan. Prints the open card(s); makes pictures only for a
    ``--yes-cost`` that names a card's id. ``generate`` (deck-types: the type's recipe) narrows which empty slots generation may plan.
    Returns what imagegen.step returns."""
    try:
        if a.images_reviewed:
            imagegen.record_safe_review(review, inp, deck, a.by)
            a.review.write_text(json.dumps({"review": review} if wrapped else review, indent=1, ensure_ascii=False))
        ledger, deck_id = _picture_ledger(a, inp, deck)
        from visuals import jobs as vjobs   # noqa: PLC0415
        bt = look.brand_tokens((deck_ctx or {}).get("brand"))
        fill = a.images == "auto"
        ctx = imagegen.Ctx(deck, inp, terr, _picture_style(a, deck_ctx, a.client), a.stages, a.images_cache or (a.stages / "images"), ledger, deck_id,
                           review=review, approver=a.approver, cap_usd=a.cap_usd, banned_extra=bt.get("imagery_bans") or [],
                           territory_usd=_territory_usd(a.stages), generate=generate, only=only if fill else None, fill=fill,
                           extra_refs=extra_refs, palette=pc.palette_line(bt), cap_raise_usd=(_cap_raise(a, inp, deck) or {}).get("usd", 0.0),
                           cap_raise=_cap_raise(a, inp, deck))
        ctx.production_note = (rep.get("production") or {}).get("card")   # 'Production: N picked, M not reachable' on the card (no cost)
        res = imagegen.step(ctx, a.images, a.yes_cost, a.hero, a.retry_unknown, a.remake_style, remake=[x.strip() for v in a.remake for x in v.split(',') if x.strip()])
        if acts and store is not None:   # deck-picture-controls: the person's paid clicks (Try again, Change this picture, Make final)
            ctx.extra_refs = list(extra_refs or ())[:3]
            imagegen.run_picture_actions(ctx, store, list(acts), deck, pc.library(deck, [a.stages]))
    except (imagegen.GenError, images.ImageError) as e:
        raise SystemExit(f"refused: {e}")
    rep["images"] = {"mode": a.images, "cards": {k: {"id": c["id"], "usd": c["usd"]} for k, c in res["cards"].items()}, "stopped_fill": res.get("stopped"),
                     "spent_usd": vjobs.spent_usd(ctx.manifest, ctx.ledger), "cap_usd": ctx.cap,
                     "client_to_runway": res["plan"].get("client_to_runway"),   # the policy that applied, said in the report too
                     "made": (res["made"] or {}).get("created", 0), "stopped": (res["made"] or {}).get("stopped"),
                     "failed": list((res["made"] or {}).get("failed") or []), "unknown": list((res["made"] or {}).get("unknown") or []),   # Runway jobs (the run log reads their errors)
                     "held": [f"{r['slide']}.{r['slot']}: {r.get('reason')}" for r in res["plan"]["slots"].values() if r["status"] in ("held", "rejected")],
                     "refusals": [{"slot": f"{r['slide']}.{r['slot']}", "reason": r["subject_refused"], "used": _refusal_used(r)}
                                  for r in res["plan"]["slots"].values() if r.get("subject_refused")],
                     "why": imagegen.slot_reasons(ctx, res["plan"], res.get("stopped") or (res["made"] or {}).get("stopped"))}   # per slot: moderation, the check, or not made
    return res


def _picture_why(deck: dict, post: dict, why: dict, auto: bool) -> dict:
    """Why each picture place still without a picture (``post['short']``), or showing one the check held, has none: the picture step's own
    reason (imagegen.slot_reasons: content moderation, refused by the check, not made), else 'not made' with the plain cause."""
    out = {}
    for ref in post.get("short") or [] if auto else []:   # with making pictures off, the line says that for every place
        if ref in (post.get("repeats") or []):
            out[ref] = why.get(ref) or "not made: the picture here repeats another slide's, and no new one was made"
        else:
            out[ref] = why.get(ref) or "not made: no picture was asked for it in this build"
    for ref, w in why.items():   # a picture made but held by the check: shown to the team only, so it is said too
        if ref not in out and w.startswith("held"):
            out[ref] = w
    return out


def _refusal_used(r: dict) -> str:
    """What a slot whose brief the lint refused got instead, in words (deck-picture-controls: never 'generic template' when nothing was made)."""
    if r.get("status") == "held":
        return "no picture"
    return {"template": "generic template", "stripped": "the brief with the refused words taken out", "slide": "a scene from the slide's own words",
            "territory": "a subject from the territory"}.get(
        r.get("subject_source"), "generic template")


def _shorten_ledger(a, inp, deck: dict):
    """The deck's lifetime ledger of shorten spend: a file beside the picture ledger, counted under the same deck id, outside any stages folder, so deleting a cache
    cannot lower what the deck has spent. Only a live build uses it."""
    if not a.live:
        return None
    from visuals import jobs as vjobs   # noqa: PLC0415
    led = a.ledger or Path(os.environ.get("NAPKIN_DECK_LEDGER") or Path.home() / ".napkin" / "deck-images" / "ledger.jsonl")
    return vjobs.Ledger(led.with_name(led.stem + ".shorten.jsonl"), a.deck_id or _deck_id(a, inp, deck))


def _deck_id(a, inp, deck: dict) -> str:
    """The id the spend ledger counts a deck under, from what the deck IS: a Deck document's own id, else a hash of the brief's words and the deck's
    title (client and project). A copied or renamed stages folder is the same deck and shares its cap."""
    if a.deck:
        import zipfile   # noqa: PLC0415
        try:
            man = __import__("yaml").safe_load(zipfile.ZipFile(a.deck).read("manifest.yaml")) or {}
            did = man.get("document_id") or man.get("id")
            if did:
                return "doc-" + str(did)
        except (OSError, KeyError, zipfile.BadZipFile):
            pass
    blob = json.dumps([{k: (f or {}).get("value") for k, f in sorted(inp.brief.items())}, deck["meta"].get("client"), deck["meta"].get("project")], sort_keys=True, ensure_ascii=False, default=str)
    return "brief-" + hashlib.sha256(blob.encode()).hexdigest()[:16]


def _territory_usd(stages: Path) -> float:
    """What the Territory tool already spent on this pitch's frames, for information on the card (never counted in the deck's cap)."""
    try:
        f = images.load_frames(stages)
    except images.ImageError:
        return 0.0
    return round(float(((f or {}).get("run") or {}).get("usd") or 0), 2)


#: G1 UAT (2026-12-11): the intake as the document shows it (``data.intake.gaps`` and ``.questions``), written beside the stages once the
#: a0 stage is read, with the type, supply and size cards in it. The server's view carries it, and the middleware writes it to the document,
#: so the Check fold and the To supply cards appear while the deck builds, at every gate and after (before, nothing wrote data.intake).
INTAKE_VIEW = "intake_view.json"


def _write_intake_view(p: Path, a0: dict) -> None:
    qs = [{**q, **({"options": [{**o, "id": str(o.get("id"))} for o in q["options"] if isinstance(o, dict)]} if isinstance(q.get("options"), list) else {})}
          for q in a0.get("questions") or [] if isinstance(q, dict)]   # the template's option id is a string
    view = {"gaps": a0.get("gaps") or {"brief_fields": [], "slide_types": []}, "questions": qs[:intake.MAX_QUESTIONS]}
    p = Path(p)
    p.parent.mkdir(parents=True, exist_ok=True)
    text = json.dumps(view, indent=1, ensure_ascii=False)
    if not p.exists() or p.read_text() != text:
        p.write_text(text)


def _read_answers(path) -> tuple:
    """The person's answers and verify decisions from ``--answers FILE``: ``(answers, verified)``. The file is the
    flat ``{qid: {text|option_id, at, skipped?}}`` it always was, or an ``intake`` object as the app keeps it
    (``{answers: {...}, verified: {<ref>: {by, at}}}``). No file: both empty."""
    if not path:
        return {}, {}
    raw = json.loads(Path(path).read_text())
    if isinstance(raw, dict) and set(raw) & {"answers", "verified"} and all(isinstance(raw.get(k), dict) for k in set(raw) & {"answers", "verified"}) \
            and not any(str(k).startswith("q_") for k in raw):
        return raw.get("answers") or {}, raw.get("verified") or {}
    return raw, {}


def main(argv=None):
    """Run the pipeline end to end and print the report."""
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--brief", type=Path, help="the brief tool's output (optional: a prompt, documents or research alone build a deck)")
    ap.add_argument("--prompt-text", help="the person's prompt, any length (cited prompt:<n>)")
    ap.add_argument("--prompt-file", type=Path, help="a text file holding the person's prompt")
    ap.add_argument("--intake-view", type=Path, help="write the intake's gaps and questions here for the document (the server passes its stages' intake_view.json)")
    ap.add_argument("--answers", type=Path, help="JSON of the person's answers to the intake questions: {qid: {text|option_id, at, skipped?}}")
    ap.add_argument("--research", type=Path)
    ap.add_argument("--evidence", type=Path, help="the research agent's evidence.json (engine/agent-server/research.py evidence): sourced figures "
                    "with market, year and URL for the insight, audience and proposition slides")
    ap.add_argument("--stages", required=True, type=Path)
    ap.add_argument("--client", required=True)
    ap.add_argument("--project", required=True)
    ap.add_argument("--agency", default="[Agency]")
    ap.add_argument("--out", required=True, type=Path)
    ap.add_argument("--master", type=Path)
    ap.add_argument("--live", action="store_true", help="run missing model stages (paid)")
    ap.add_argument("--format", choices=("pitch", "full"), default="pitch",
                    help="pitch (default): the presented story, then an appendix; full: every slide in story order")
    ap.add_argument("--max-slides", type=int, default=None, metavar="N",
                    help="the ten-slide target (spec.RESERVE): aim at N presented slides in place of 10. A deck never presents more than 15: a larger N "
                         "is held to 15, with a note. A limit the buyer, the brief or a document states, and a tender's or credentials deck's own limit, still win")
    ap.add_argument("--add-slide", action="append", default=[], metavar="ID",
                    help="build this slide from the reserve into the deck (an id from reserve.json, rv-<type>-<hash>; repeatable): it is checked like any "
                         "slide and the target rises by one for it. An id the reserve does not hold, or one past the 15-slide ceiling, is refused")
    ap.add_argument("--slide-asks", type=Path, metavar="FILE",
                    help="the person's recorded 'Make this slide' asks from the Deck page (JSON [{id, by: human:<id>, at}], the document's run.add_slides): "
                         "each is built in like --add-slide, but one past the 15-slide ceiling, or one the reserve no longer holds, is listed in "
                         "meta.present.refused with why and the deck is built without it")
    ap.add_argument("--lineup", type=Path, metavar="FILE",
                    help="deck-lineup-ui: the person's line-up from the storyline sign-off (JSON {lineup: [slide types], by: human:<id>, at}, the "
                         "document's run.lineup_choice): the type's line-up for this run; what they left out waits in More slides you can add")
    ap.add_argument("--move-out", type=Path, metavar="FILE",
                    help="deck-lineup-ui: the person's Move out asks on presented slides (JSON [{id, by: human:<id>, at}], the document's "
                         "run.move_out): each slide is held back beside the deck; the cover, a core slide and a must-have's only answer stay")
    ap.add_argument("--write-slides", type=Path, metavar="FILE",
                    help="deck-lineup-ui: Add a slide (JSON [{type, by: human:<id>, at}], the document's run.write_slides): each slide type is "
                         "written once by one stage d call (live only), recorded in slide_writes.json, and presented")
    ap.add_argument("--slide-level", type=Path, metavar="FILE",
                    help="package 67: the slide view's whole-slide actions from the Deck page (JSON {edits: [review.edits slide_again and undo "
                         "entries], appendix: [review.appendix moves]}): each slide asked for is written again once (live only) and put back on "
                         "every build; each move takes a slide out of the presented story to the front of the appendix (deck/slide_level.py)")
    ap.add_argument("--audience", choices=("review", "client"), default="review",
                    help="client: drop agency notes and fail the gate on any agency-only text left on screen")
    ap.add_argument("--animate", choices=("auto", "click"), help="native PowerPoint animations: builds play on their own, or one per click")
    ap.add_argument("--hyperframes", action="store_true", help="also write a HyperFrames slideshow project (hyperframes/)")
    ap.add_argument("--builds", action="store_true", help="HyperFrames: one click per block instead of one per slide")
    ap.add_argument("--kind", choices=tuple(profiles.KIND_TO_PROFILE), default=None,
                    help="the deck type: agency (default, unless the person's answer to q_deck_type chooses), investor (seed) pitch, "
                         "tender (a tender response, profile tender_response), credentials (a chemistry-meeting deck) or creative (a creative work "
                         "session, profile creative_work)")
    ap.add_argument("--type", dest="deck_type", choices=profiles.ids(), default=None,
                    help="the person's explicit pick on the type picker (deck-types): ranks with --kind above an answer to q_deck_type, an inference "
                         "and the default. A Deck document's inputs.deck_type is the same pick; --kind wins for the run when both are given")
    ap.add_argument("--inferred-type", dest="inferred_type", choices=profiles.ids(), default=None,
                    help="the type the engine server read from a request with no pick ('Not sure') and planned its gates for (UAT 2026-12-10: "
                         "a tissue-session prompt was built as an agency pitch because the server passed --kind agency). Ranks as an inference: "
                         "below --kind, --type and an answer to q_deck_type")
    ap.add_argument("--confirm-stages", action="store_true",
                    help="a person's yes to the model stages a type change needs (deck-types, with --live): without it a change that needs new writing is "
                         "refused before any call, naming the stages. Pictures are never re-made by a type change either way")
    ap.add_argument("--same-type", action="store_true",
                    help="the caller (the engine server) has checked that this run continues the type it started with, so the stages not yet written are "
                         "the next gate's, not a type change's new writing: the --live refusal does not apply")
    ap.add_argument("--doc", action="append", default=[], metavar="KEY=PATH",
                    help="a client document (PDF page by page, or text), cited as doc:KEY#pN; repeatable")
    ap.add_argument("--brand", type=Path, help="brand JSON: name, colors (THEME keys, accent_ink), head/body fonts, logo files")
    ap.add_argument("--style", type=Path, help="a Style Pack: a folder (style.yaml and images) or a Style Pack .clan; its deck colours and type "
                                               "(empty by default) rank above the agency look (deck-look-kits)")
    ap.add_argument("--agency-look", type=Path, help="the signed-in person's agency look, JSON (id, rev, accent, base, accent_ink, accent_use, surface): "
                                                     "it dresses the deck automatically unless --no-agency-look; an agency with no look passes none")
    ap.add_argument("--update-look", action="store_true", help="take the agency's current look (--agency-look) in place of the one this deck recorded when it was built")
    ap.add_argument("--deck", type=Path, help="a Deck document (.clan): the brief, research and look come from it (the runner's path); an attached Style Pack or Brand Clan "
                                              "is never read as research and a Brand Clan's pins never reach the facts")
    ap.add_argument("--no-agency-look", action="store_true", help="this deck opts out of the agency look (look.agency_look.use false)")
    ap.add_argument("--wears", choices=look.WEARS, default="agency",
                    help="whose brand the deck wears: agency (default; a client kit gives only its logo and imagery bans), client or co_branded")
    ap.add_argument("--strict-brand", action="store_true", help="only the kit's given tokens: ignore Style Pack literals and the agency look")
    ap.add_argument("--density", choices=spec.DENSITY_LEVELS, default=None,
                    help="how much a content slide holds: lean (about 30 words), standard (60), detailed (the type's budget). Without it the engine resolves it by format "
                         "(a presented pitch is lean, a leave-behind detailed) and stamps meta.preferences.density with its source")
    ap.add_argument("--size", choices=spec.SLIDE_SIZES, default=None,
                    help="the slide size (deck-slide-size): 16:9 (default), 4:3 or a4 (A4 landscape, 297 x 210 mm). Without it: the Deck document's look.size, "
                         "a --master's own size, the deck type's (with the recipes on: a tender and a deck sent to be read are A4), else 16:9. Margins and type "
                         "stay the same size; the layouts reflow and the fit ladder takes what no longer fits. A4 defaults to density detailed")
    ap.add_argument("--layout", action="append", default=[], metavar="SLIDE=ID",
                    help="a person's layout swap for one slide (repeatable); honoured when the layout holds the slide, else layout_unknown")
    ap.add_argument("--no-layout-plan", action="store_true", help="skip the layout plan: the renderers choose as before the library (rollback)")
    ap.add_argument("--no-notes", action="store_true", help="a notes-free export: no speaker notes in the pptx (the moved points go with them)")
    ap.add_argument("--no-qa", action="store_true", help="skip stage h, the rendered-slide QA (qa.json): the repair loop reads the QA, so it does not run either")
    ap.add_argument("--no-repair", action="store_true", help="turn the repair loop off: no round, no issues.json, the output is exactly the engine without it")
    ap.add_argument("--text-mode", choices=spec.TEXT_MODES, default=None,
                    help="condense: the repair loop may move whole points to the speaker notes and shorten wording with the slide's own words; preserve: it never does. Absent: no shorten and no loop move (the app's default is condense and the runner passes it)")
    ap.add_argument("--repair-policy", type=Path, help="a repair policy file over policy/repair.yaml (tests and experiments)")
    ap.add_argument("--approve-shorten", metavar="ID", default=None,
                    help="a person's yes to shortening a deck built for --audience client: the approval id for these exact words (apv_..., printed in the repair report's skipped list); "
                         "any change to the shortenable words voids it. A bare flag is not a yes")
    ap.add_argument("--until", choices=UNTIL_CHOICES, default=None,
                    help="stop after this stage and write report.json (stages a0 a b c d, or i for an investor deck); 'deck' stops once the deck "
                         "is assembled and validated, before any file is rendered. Stage outputs stay in --stages: a later run carries on from them")
    ap.add_argument("--pictures", choices=("creative_cover", "creative", "none"), default=None,
                    help="place pictures that already exist (stages/frames.json from deck.from_territory, and --image): creative_cover (the "
                         "creative slides, the cover and the divider), creative, or none. Absent: frames.json is ignored and no slot is written")
    ap.add_argument("--production", nargs="?", const=True, default=False, metavar="FILE",
                    help="place the Production Tool's pictures: the key visual on the cover and the idea, each execution the size its channel matches. "
                         "Bare: stages/production.json from deck.from_production. With FILE (a Production .clan, or its export zip): the picker "
                         "(deck.prod_picker) lists every asset from metadata, picks by rule and pulls only the picked pictures (the .clan's own, then "
                         "https with --production-fetch, then the zip). Nothing is made or spent; implies --pictures creative_cover unless --pictures says otherwise")
    ap.add_argument("--members", type=Path, metavar="FILE",
                    help="the research the Deck document carries, JSON {facts, findings, sources, decisions} (the engine server's way: the middleware sends it): "
                         "taken as the deck's research evidence when no --research is given")
    ap.add_argument("--clean-export", action="store_true",
                    help="the exported files carry no internal check banner (DRAFT, CHECK FAILED), no bracket placeholder and no open 'to confirm' on a slide: "
                         "open items go to the appendix, and the page numbers and notes carry no ids (the cloud's web render)")
    ap.add_argument("--client-copy", type=Path, metavar="DIR",
                    help="a review build also writes the client copy into DIR (deck.pptx, deck.html, deck.pdf): the same finished deck drawn for the "
                         "client, approved pictures only and designed panels always. Written only when a picture is held back; else DIR is removed "
                         "(the review files are the client's too). report.client_copy says which")
    ap.add_argument("--brand-upstream", type=Path, metavar="FILE",
                    help="the Brand Clan the deck wears, JSON {id, version?, data, logos, examples?} as the engine server writes it from the middleware's "
                         "request (its logo files and example pictures in base64, keyed human/assets/brand/<id>/<file>); a --deck wins")
    ap.add_argument("--brief-upstream", type=Path, metavar="FILE",
                    help="the brief this deck was spun off from, carried whole (JSON {id, data}: the source document id and its shared/data.yaml): the deck "
                         "builds from its fields (the engine server's way: the middleware sends it). A --brief or --deck wins")
    ap.add_argument("--production-upstream", type=Path, metavar="FILE",
                    help="the Production project this deck was spun off from, carried whole (JSON {id, data}: the source document id and its shared/data.yaml): "
                         "its finals fill the slots first, then the rules for the empty ones; its pictures are fetched by link from the relay. A --deck document "
                         "that carries one under data.upstream needs no flag. An explicit --production beats it")
    ap.add_argument("--research-upstream", type=Path, metavar="FILE",
                    help="deck-carry: the Research document the deck carries, cut to its report and questions (JSON {id, data: {report, asks}}): "
                         "answered questions in its report become findings the deck can cite, its confirm and not-researched lists open questions")
    ap.add_argument("--territories-upstream", type=Path, metavar="FILE",
                    help="the Territories document this deck was spun off from, carried whole (JSON {id, data}): the routes the person sent are gate 2's "
                         "territories (the judge's first pre-picked) and the route picked is the one the idea is written from, with its own lines. No model "
                         "is called for stage c. A --deck document that carries one under data.upstream needs no flag. A stage c already recorded stands")
    ap.add_argument("--fresh", default="", metavar="PARTS",
                    help="deck-simple-plan: on a deck planned from its sources, the parts to write fresh with today's writers instead of reusing "
                         "the sources (comma list of storyline, idea, executions, plan, case). Each is one model call or a few, for that part only")
    ap.add_argument("--production-fetch", action="store_true",
                    help="with --production FILE: download picked pictures from their https:// locations (hosts on policy/production_fetch.yaml only; "
                         "empty by default, so it refuses until the hosts are named). Off: nothing is downloaded")
    ap.add_argument("--production-agent", action="store_true",
                    help="with --production FILE: a Claude (Sonnet) call breaks ties the rules leave, on metadata rows only (about $0.01 a tie). Off: the newest wins")
    ap.add_argument("--production-pick", action="append", default=[], metavar="SLIDE.SLOT=KEY",
                    help="with --production FILE: a person's swap of a slot's Production picture to another of its candidates (repeatable; recorded in "
                         "stages/production_choices.json and kept for later builds). The app's review.production, given with --review, says the same")
    ap.add_argument("--production-look", action="store_true",
                    help="with --production FILE: a vision check of the pulled pictures (local Ollama, else Claude Haiku; 8 at most) that only flags them")
    ap.add_argument("--image", action="append", default=[], metavar="SLIDE.SLOT=FILE",
                    help="place a picture you supply on a slide of a picture type (never an evidence slide; the slot 'logo' is refused); repeatable")
    ap.add_argument("--image-rights", action="append", default=[], metavar="SLIDE.SLOT=RIGHTS",
                    help="own, licensed or client_supplied for a supplied picture; with none it is recorded as reference_only and not placed")
    ap.add_argument("--review", type=Path, help="the person's review JSON ({pinned, images}) as the app keeps it: stamps approvals on the pictures")
    ap.add_argument("--approver", help="the deck's picture approver, human:<id>: only a decision by this person is stamped as approved")
    ap.add_argument("--picture-label", default=spec.PICTURE_LABEL, help="what a picture is labelled until approved (up to 30 characters, no digit, no name)")
    ap.add_argument("--picture-source", choices=spec.PICTURE_SOURCES, default="existing",
                    help="existing: only pictures we already have. generated: also pictures made for empty slots (same as --images plan unless --images says more)")
    ap.add_argument("--images", choices=imagegen.MODES, default="off",
                    help="make pictures for the empty slots (deck-image-gen): subjects (the subject card; with --yes-cost the one model call), plan (the "
                         "picture card, no network) or live (make exactly the jobs on the card --yes-cost names). auto (deck-picture-controls, the "
                         "switch on): the slots the deck is short of get pictures at once, within the cap, no card. off: nothing is planned")
    ap.add_argument("--yes-cost", metavar="CARD_ID", help="a person's yes to ONE card: its id (c_ and 8 hex). A missing, different or stale id is refused before any call")
    ap.add_argument("--hero", action="append", default=[], metavar="SLIDE.SLOT", help="ask for a final (pro) picture of an approved, guard-checked draft (a card of its own)")
    ap.add_argument("--retry-unknown", action="store_true", help="put jobs whose create got no answer (they may be charged) on the card again")
    ap.add_argument("--remake", action="append", default=[], metavar="SLIDE.SLOT",
                    help="a person asks to make this made picture again, from its recorded subject: it goes on the next card as a new attempt (never automatic; two pictures per slot at most)")
    ap.add_argument("--remake-style", action="store_true", help="put pictures made with another Style Pack on the card (a changed pack never remakes by itself)")
    ap.add_argument("--marks", type=Path, help="the parts marked Confidential, JSON [{path, text, kind}] (an empty list is a real answer); they no longer hold a picture or a shorten request (owner, 26 Nov 2026)")
    ap.add_argument("--images-cache", type=Path, help="where the picture jobs, plan and manifest live (default: <stages>/images)")
    ap.add_argument("--pictures-store", type=Path, help="deck-picture-controls: where each slot's picture versions live (default: the images cache); "
                                                         "the server keeps it per document so a rebuild keeps every version")
    ap.add_argument("--deck-id", help="DEV ONLY (needs --dev): the id the spend ledger counts this deck under. Normally it comes from the deck's content (the document id, "
                                      "or a hash of the brief and the deck title), so a copied folder shares one cap")
    ap.add_argument("--ledger", type=Path, help="DEV ONLY (needs --dev): the spend ledger file (normally $NAPKIN_DECK_LEDGER or ~/.napkin/deck-images/ledger.jsonl)")
    ap.add_argument("--dev", action="store_true", help="allow --deck-id and --ledger: they can split one deck's spend across ledgers, so they are for tests and tools that own both")
    ap.add_argument("--hosted", action="store_true", help=argparse.SUPPRESS)   # the deck server: it owns the ledger and the deck id, so --dev is no warning there
    ap.add_argument("--cap-usd", type=float, default=None, help="a cap for this deck's pictures (default 2.00, at most 2.50 for this flag; a person's one --cap-raise of at most 1.00 lifts the cap, never past a 3.00 ceiling; the subject call, the gap fill, Review actions and failures count)")
    ap.add_argument("--cap-raise", type=Path, help="a person's one raise of this deck's picture cap, JSON {by: human:<id>, at, usd} (usd at most 1.00; "
                                                    "never past 3.00; recorded beside the spend ledger, refused if one was already used)")
    ap.add_argument("--images-reviewed", action="store_true", help="record a person's review of a sensitive brief in --review (needs --by human:<id>)")
    ap.add_argument("--by", help="who reviewed (human:<id>) with --images-reviewed")
    ap.add_argument("--images-only", action="store_true", help="rebuild from the recorded stages only (never a text model); refuses if any text stage is missing")
    a = ap.parse_args(argv)
    a.pictures_asked = a.pictures is not None   # deck-types: a person's own --pictures beats the type's picture default
    if a.picture_source == "generated" and a.images == "off":
        a.images = "plan"
    if (a.images != "off" or a.production) and a.pictures is None:
        a.pictures = "creative_cover"
    if a.production and a.pictures == "none":
        ap.error("--production places pictures and --pictures none asks for none: drop one")
    if (a.production_fetch or a.production_agent or a.production_look or a.production_pick) and not isinstance(a.production, str):
        ap.error("--production-fetch, --production-agent, --production-look and --production-pick work on a Production file: give --production FILE (.clan or zip)")
    prod_picks = {}
    for x in a.production_pick:
        sk, eq, key = x.partition("=")
        if not (eq and key and re.fullmatch(r"s[0-9]{2,3}\.[a-z][a-z0-9_]{1,23}", sk)):
            ap.error(f"--production-pick needs SLIDE.SLOT=KEY (e.g. s11.picture=size_...), got {x!r}")
        prod_picks[sk] = {"key": key, "by": "a person (--production-pick)", "at": time.strftime("%Y-%m-%dT%H:%M:%S")}
    if a.images_only and a.live:
        ap.error("--images-only never calls a text model: drop --live")
    try:   # deck-simple-plan: the parts to write fresh are checked before any stage
        from . import sourced as _sourced   # noqa: PLC0415
        _sourced.check_fresh([x.strip() for x in a.fresh.split(",") if x.strip()])
    except ValueError as e:
        ap.error(f"--fresh: {e}")
    if a.cap_usd is not None and not (0 < a.cap_usd <= 2.5):
        ap.error("--cap-usd must be above 0 and at most 2.50: the per-deck cap is Sai's and nothing raises it")
    a.cap_raise_req = None
    if a.cap_raise:
        try:
            a.cap_raise_req = pc.read_raise(json.loads(a.cap_raise.read_text()))
        except (OSError, ValueError) as e:   # pc.ControlError is a ValueError
            ap.error(f"--cap-raise: {e}")
    if (a.deck_id or a.ledger) and not a.dev:
        ap.error("--deck-id and --ledger split a deck's spend across ledgers and need --dev")
    if a.dev and (a.deck_id or a.ledger) and not a.hosted:   # the server passes them on every run by design (its ledger, the document id)
        print("WARNING: --dev: the spend ledger or deck id was set by hand, so this deck's cap is not shared with its other builds. Never use this for a real run.", file=sys.stderr)
    if a.yes_cost and a.images == "off":
        ap.error("--yes-cost is the yes to a picture card: give --images subjects or live with it")
    if a.images_reviewed and not (a.review and a.by):
        ap.error("--images-reviewed needs --review FILE and --by human:<id>")
    if a.pictures == "none" and a.image:
        ap.error("--image asks for a picture and --pictures none asks for none: drop one")
    try:
        supplied = images.parse_image_args(a.image, a.image_rights)
    except images.ImageError as e:
        ap.error(str(e))
    if a.prompt_text and a.prompt_file:
        ap.error("give --prompt-text or --prompt-file, not both")
    prompt_text = (a.prompt_file.expanduser().read_text(encoding="utf-8", errors="replace") if a.prompt_file else a.prompt_text or "").strip()
    if not (prompt_text or a.doc or a.brief or a.research or a.deck):
        ap.error("nothing to build a deck from: give a prompt (--prompt-text or --prompt-file), a document (--doc), a brief (--brief) or research (--research)")
    a.out.mkdir(parents=True, exist_ok=True)
    images.wipe_stale(a.out)   # every build, --until deck included: no repair round, repair.json, issues.json or qa.json from an earlier build
    if a.client_copy:   # package 54: an earlier build's client copy never stands beside this build's files (a build that stops early writes none)
        shutil.rmtree(a.client_copy, ignore_errors=True)
    if a.live:
        a.stages.mkdir(parents=True, exist_ok=True)   # a live run writes each stage here as it goes; a missing folder used to fail after the first paid call
    rep = {"stages": runlog.StageRows(), "started": time.strftime("%Y-%m-%dT%H:%M:%S")}   # each row set is a line in the service log (server runs)
    t0 = time.time()

    t = time.time()
    docs = []
    for d in a.doc:
        key, eq, path = d.partition("=")
        if not (eq and key.strip() and path.strip()):
            ap.error(f"--doc needs KEY=PATH, got {d!r}")
        if key in {k for k, _ in docs}:
            ap.error(f"--doc key {key!r} is given twice: each document needs its own key")
        docs.append((key, Path(path).expanduser()))
    answers, verified = _read_answers(a.answers)
    deck_ctx = None
    if a.deck:
        try:
            inp, deck_ctx = inputs.from_deck_document(a.deck)
        except inputs.MarksError as e:
            raise SystemExit(f"refused: {e}")
        if prompt_text:
            inp.prompt_text = prompt_text
    else:
        try:
            inp = inputs.load(a.brief, a.research, a.stages / "doc_facts.json", docs, prompt_text=prompt_text, answers=answers, verified=verified)
        except inputs.MarksError as e:
            raise SystemExit(f"refused: {e}")
    if a.members and not a.research:
        try:
            inputs.apply_research(inp, json.loads(a.members.read_text()))
        except (OSError, ValueError) as e:
            raise SystemExit(f"refused: --members must be a JSON file of the carried research ({e})")
    vouched = _review_vouched(a)
    if vouched:   # package 65: the parts a person vouched for (intake.verified.<part id>, carried in the review), validate reads them
        have = inp.verified or {}   # the document's own entry stands, unless only the review's names the words vouched for (sha)
        inp.verified = {**vouched, **{k: v for k, v in have.items() if not (k in vouched and vouched[k].get("sha") and not (isinstance(v, dict) and v.get("sha")))}}
    took_upstream = _brief_upstream(a, inp)   # spun off a brief: its fields (before a Production project's, which yields to it)
    _research_upstream(a, inp, rep)   # deck-carry G3: the research's answered questions and its confirm / not-researched lists
    deck_ctx = _brand_upstream(a, deck_ctx)   # the Brand Clan the deck wears, as the middleware carries it (acceptance A60)
    _add_marks(a, inp)
    if a.evidence:   # pitch-ready: the evidence track's sourced figures (research.py evidence), citable as f_ev<n> with their sources
        from . import pitch_ready   # noqa: PLC0415
        ev_facts, ev_sources = pitch_ready.load_evidence(a.evidence)
        inp.facts.update(ev_facts)
        inp.sources.update(ev_sources)
        inp.coverage["evidence_findings"] = len(ev_facts)
    _master_size(a, _explicit_size(a, deck_ctx, answers))   # deck-slide-size: a master/size conflict is refused here, before any paid stage
    prod_up = _production_upstream(a, inp, deck_ctx)   # production-spinoff: the Production project carried whole, unless a --production file was given
    prod_brief = prod_up   # deck-carry: the project whose brief the deck read, kept when an investor deck drops its pictures below
    terr_up = _territories_upstream(a, deck_ctx)   # territories-spinoff-out-deck: the routes sent from Territories, carried whole
    if prod_up and a.pictures is None:
        a.pictures = "creative_cover"
    if _brand_examples(deck_ctx) and a.pictures is None:   # deck-more-pictures: the Brand Clan's own pictures are placed like Production's
        a.pictures = "creative_cover"
    rep["stages"]["inputs"] = {"secs": round(time.time() - t, 2), "model": None, "tokens_in": 0, "tokens_out": 0, "usd": 0}
    pick = a.deck_type or (deck_ctx or {}).get("deck_type")   # deck-types: the person's explicit pick (--type, or the document's inputs.deck_type)
    try:
        choice = intake.chosen_type(inp, a.kind, pick, getattr(a, "inferred_type", None))   # --kind, then the pick, then the person's answer, then (recipes on) a high-confidence inference, then the default
    except profiles.ProfileError as e:
        raise SystemExit(f"refused: {e}")
    profile = profiles.load(choice["type"])
    kind = profile["kind"]                     # which assembler: agency or investor
    from . import lineup as lineup_mod   # noqa: PLC0415  deck-lineup-ui: the person's line-up, Move out and Add a slide
    try:
        raw_lineup = json.loads(a.lineup.read_text()) if a.lineup else None
        write_asks, write_left = lineup_mod.check_write_asks(profile, json.loads(a.write_slides.read_text())) if a.write_slides else ([], [])
        move_asks = json.loads(a.move_out.read_text()) if a.move_out else None
    except (OSError, ValueError) as e:   # lineup.AskError is a ValueError, as is a file that is not JSON
        raise SystemExit(f"refused: {e}") from None
    try:
        lineup_ask = lineup_mod.check_lineup_ask(profile, raw_lineup)
    except lineup_mod.AskError as e:   # one made for another type, or one this type cannot present: the type's own line-up, and why
        lineup_ask, rep["lineup_left_out"] = None, str(e)
    base_profile = profile
    if lineup_ask:   # the slides written stay the same: only which are presented changes
        profile = profiles.with_lineup(profile, lineup_ask["lineup"])
    rec = profiles.recipe(profile, a.format) if profiles.recipes_on() else None   # deck-types: resolved once (None with the flag off)
    if rec and not a.pictures_asked and a.pictures is not None:
        a.pictures = rec["pictures"]["on"]   # the person set no picture preference: the type's default (only where pictures were asked for at all)
    if prod_up and (kind == "investor" or a.pictures == "none"):   # nobody asked for it by flag: an investor deck or a no-pictures run just does not use it
        prod_up = None
        if kind == "investor" and not a.pictures_asked and a.images == "off":
            a.pictures = None
    elif kind == "investor" and _brand_examples(deck_ctx) and not a.pictures_asked and a.images == "off" and not a.production:
        a.pictures = None   # deck-more-pictures: the Brand Clan's examples are a pitch's pictures, as Production's (an investor deck takes none)
    if a.production and kind == "investor":   # never silently ignored, and refused before any stage runs or spends
        raise SystemExit("refused: --production places the Production Tool's campaign pictures on a pitch deck's cover, idea and executions; "
                         "an investor deck has none of those slides. Drop --production")
    rep["type"] = {"id": profile["id"], "source": choice["source"], "note": choice["note"], **({"evidence": choice["evidence"]} if choice.get("evidence") else {})}
    if rec:   # deck-types: the recipe this run builds from, resolved once (flag off: no key, the report is today's)
        rep["recipe"] = {"type": rec["type"], "format": rec["format"], "length": rec["length"], "layouts": rec["layouts"], "not_built": rec["not_built"],
                         "density": rec["density"]["level"], "pictures": rec["pictures"], "brand": rec["brand"], "titles": rec["titles"],
                         "size": {"value": rec["size"], "applied": False, "waits_on": "deck-slide-size"}}
    _carry_setup(inp, kind, profile, terr_up, deck_ctx, rep)   # deck-carry G1, G2, G4: routes, Ideation insights and the brand's voice
    rep["type_question"] = intake.type_card_for(inp)   # computed in code: it exists even when no a0 stage ran
    supply = intake.supply_questions(inp, kind, profile if profile["arrange"] == "spine" else None)   # computed in code: what only the person knows
    rep["supply_questions"] = supply
    rep["coverage"] = inp.coverage
    pages = {k: d["pages"] for k, d in inp.docs.items() if d.get("pages")}
    if pages:
        rep["doc_pages"] = pages   # every page of every document read (never dropped)

    names = profiles.stage_names(profile, INVESTOR_STAGE_FILES if kind == "investor" else STAGE_FILES)
    src_on = _sourced_setup(a, inp, kind, profile, terr_up, rep)   # deck-simple-plan: plan from the attached brief and greenlit route
    extras = _brief_extras(a, took_upstream, prod_brief) if inp.coverage.get("brief_source") in ("brief-maker clan", "production") else None
    if src_on and a.live:
        _fresh_changed(a, rep)
    if rec:   # deck-types slice 6: a type change re-plans for free from recorded stages, and asks first when it needs a model stage
        rep["type_change"] = _type_change(a, profile)
    if a.until not in (None, "deck") and a.until not in names:
        ap.error(f"--until {a.until}: this deck type has no such stage (it runs {', '.join(names)})")
    if a.images_only:
        need = [fn for k, fn in names.items() if k != "a0"] + ["fit.json", "e_copy.json", "red_team.json"] + ([imagegen.STAGE_G_FILE] if a.images == "live" else [])
        gone = [fn for fn in need if not (a.stages / fn).exists()]
        if gone:
            raise SystemExit("refused: --images-only rebuilds from recorded stages and the following are missing: " + ", ".join(gone))
    st = {}
    for k, fn in names.items():
        p = a.stages / fn
        if extras is not None and k not in ("a0", "a"):   # deck-carry: the brief's other fields, once the intake and stage a have read the brief
            from . import sourced as sourced_mod   # noqa: PLC0415
            added = sourced_mod.add_brief_extras(inp, extras)
            if added:
                inp.coverage["brief_fields_added"] = added
            if getattr(a, "sourced_extras", None) is not None:
                rep["sourced"]["brief_fields_added"] = added
            extras = None
        if k == "a0" and not p.exists() and not (a.live and _needs_intake(inp)):
            if a.until == k:
                return _stopped(a, rep, t0, k)
            continue   # intake adds no stage, and no cost, when the brief supplies everything or there is nothing else to read
        if p.exists() and _keep_cached(a, k, p, rep):   # package 12: a recorded stage that fails its check is made again, not replayed
            st[k] = json.loads(p.read_text())
            if k == "a0":
                errs = intake.validate_a0(st[k])
                if errs:
                    raise SystemExit(f"{p} is not a valid a0 intake: " + "; ".join(errs[:5]))
            rep["stages"][k] = {"source": "recorded", "produced_by": st[k].get("produced_by"),
                                **(st[k].get("usage") or {"tokens_in": 0, "tokens_out": 0, "usd": 0, "secs": 0})}
        elif a.live and k == "b" and src_on:   # deck-simple-plan: stages b, c and d from the sources, in one Sonnet call
            _sourced_plan(a, inp, st, profile, terr_up, deck_ctx, rep)
        elif a.live and k == "c" and terr_up:   # the routes the person sent are the territories: no model call, no invented ones
            try:
                st[k], usage = from_territory.stage_c_from_document(*terr_up), {"tokens_in": 0, "tokens_out": 0, "usd": 0, "secs": 0, "model": None}
            except from_territory.FromTerritoryError as e:
                raise SystemExit(f"refused: {e}")
            st[k]["usage"] = usage
            p.write_text(json.dumps(st[k], indent=1, ensure_ascii=False))
            rep["stages"][k] = {"source": "territories", **usage}
        elif a.live:
            from . import stages
            with stages.part_files(a.stages):   # package 19: stage d's parts are kept here until the whole stage is written
                st[k], usage = stages.run_stage(k, inp, st, profile)
            st[k]["usage"] = usage   # kept with the output, so a later recorded run still reports its cost
            p.write_text(json.dumps(st[k], indent=1, ensure_ascii=False))
            rep["stages"][k] = {"source": "live", **usage}
        else:
            rep["stages"][k] = {"source": "missing"}
        if k == "a" and k in st:   # a requirement that cites the prompt as a document ('doc:prompt#1') cites it as prompt:<n>, which resolves
            from . import refs as _refs   # noqa: PLC0415
            _refs.repair_prompt_refs(st[k], inp)
        if k == "b" and k in st:   # the evidence each insight candidate names in its from line is read with it (the judge and the slide)
            assemble.name_from_refs(st[k])
        if k == "b" and k in st:   # the insight is judged BEFORE territories (c) and the idea (d) are written, so they are written against the insight the deck shows
            _judge_insight(a, inp, st, profile, rep)
            _follow_judge(a, st, rep)
        if k == "a0" and k in st:   # later stages and the build read the brief with the intake's fields in it
            st[k]["gaps"] = intake.gap_report(inp, st[k], kind)
            asked = len(st[k]["questions"])   # the stage's own questions, before the deck type question joins them
            card = None if choice["source"] == "pick" else intake.type_card_for(inp)   # deck-types: a picked type is not asked again (its place goes to another question)
            intake.add_type_question(st[k], card, profile if profile["arrange"] == "spine" else None)   # the deck type is the first question; a legacy type adds none of its own, so its deck is unchanged
            intake.add_supply_questions(st[k], supply)   # after the type question and the stage's own, within the five-question cap
            if profiles.recipes_on() and not a.master and not _explicit_size(a, deck_ctx, answers):   # deck-slide-size: asked only when nobody chose a size and no master fixes it
                intake.add_size_question(st[k], intake.size_card_for(inp, a.format))
            inp.intake = st[k]
            rep["intake"] = {"applied": intake.apply_a0(inp, st[k]), "gaps": st[k]["gaps"], "questions": asked,
                             "questions_total": len(st[k]["questions"])}
            if getattr(a, "intake_view", None):
                _write_intake_view(a.intake_view, st[k])
        if a.until == k:
            return _stopped(a, rep, t0, k)

    if (st.get("c") or {}).get("from_territories"):   # the routes' own words are inputs: a figure in a line is the person's, not invented
        inp.carried_text = json.dumps(st["c"].get("territories"), ensure_ascii=False)
    elif (inp.carried_routes or {}).get("territories"):   # deck-carry G1: the routes a credentials deck shows are the person's words too
        inp.carried_text = json.dumps(inp.carried_routes["territories"], ensure_ascii=False)
    _criterion_answers(a, inp, st, profile, rep)
    if write_asks or write_left:   # deck-lineup-ui: Add a slide, each written once (live only) beside this stage d, and presented
        got = lineup_mod.write_asked(a.stages, write_asks, inp, st, profile, a.live)
        rep["write_slides"] = got["rows"] + write_left
        if got.get("usage"):
            rep["stages"]["d_on_request"] = {"source": "live", **got["usage"]}
        if got["written"]:
            profile = profiles.with_lineup(base_profile, (lineup_ask or {}).get("lineup"), extra=got["written"])

    t = time.time()
    fp = a.stages / "fit.json"   # the fit judge reads an assembled deck; its verdicts decide what a pitch presents
    fit = json.loads(fp.read_text()) if fp.exists() else None
    builder = assemble.build_investor if kind == "investor" else assemble.build
    frames, bound, prod, picker_src = None, None, None, None
    names = [x for x in (a.client, a.agency) if x]
    if a.brand and a.brand.exists():   # the brand's own name may not label or describe a picture either: read before any frame is bound
        try:
            bn = json.loads(a.brand.read_text()).get("name")
        except ValueError:
            bn = None
        names += [bn] if bn else []
    try:
        label = images.clean_label(a.picture_label, names)
        if a.approver and not images.APPROVER.match(a.approver):
            raise images.ImageError("--approver must be human:<id>: only a person approves a picture")
        if a.pictures and kind != "investor":   # frames.json is read ONLY with --pictures: a stray one in a stages folder changes nothing
            frames = images.load_frames(a.stages)
            if frames and frames.get("territories_sha256_12") and frames["territories_sha256_12"] != images.territories_sha((st.get("c") or {}).get("territories")):
                raise images.ImageError("frames.json was made for other territories than c_territories.json now holds (its territories hash differs): "
                                        "frames bind by territory id, so they would sit on the wrong slides. Run deck.from_territory again, with --replace")
            if frames:
                bound = images.bind_frames(None, frames, st.get("c") or {}, a.pictures, names)
            if isinstance(a.production, str):   # a .clan or the export zip: opened and checked now, picked once the deck exists (deck-prod-picker)
                from . import prod_picker
                picker_src = prod_picker.Source(Path(a.production).expanduser())
            elif prod_up and not a.production:   # the Production project carried in the deck: finals first, pictures by link (production-spinoff)
                from . import prod_picker
                picker_src = prod_picker.CarriedSource(*prod_up)
            elif a.production:   # production.json is read ONLY with --production: a stray one changes nothing (deck-prod-assets)
                prod = images.load_production(a.stages)
                if prod is None:
                    raise images.ImageError(f"--production: {a.stages}/production.json is missing. Run deck.from_production BUNDLE.zip --stages {a.stages} first")
    except images.ImageError as e:
        raise SystemExit(f"refused: {e}")
    except ValueError as e:   # from_production.FromProductionError (and a YAML error) from the picker's file: refused before any build
        raise SystemExit(f"refused: {'--production ' + Path(str(a.production)).name if a.production else 'the Production project this deck carries'}: {e}")
    extra = {"pictures": bound} if bound else {}
    if (picker_src or prod) and kind != "investor":   # a deck whose pictures are Production's finals: its executions keep their own slides
        extra["production"] = True
        _doc = (prod_up[1] if prod_up else getattr(picker_src, "doc", None)) or {}
        extra["working_title"] = str(((_doc.get("project") or {}) if isinstance(_doc, dict) else {}).get("title") or "")   # the name Start prefilled: not a cover title
    if a.max_slides is not None or a.add_slide or a.slide_asks or move_asks:   # the ten-slide cap: the person asks for more slides, or for slides from the reserve
        try:
            asked = json.loads(a.slide_asks.read_text()) if a.slide_asks else None   # package 40: 'Make this slide', as the document records it
            extra["present"] = assemble.check_present_ask(a.max_slides, a.add_slide, asked, move_asks)
        except (OSError, ValueError) as e:   # assemble.ReserveError is a ValueError, as is a file that is not JSON
            raise SystemExit(f"refused: {'--slide-asks: ' if not isinstance(e, assemble.ReserveError) else ''}{e}") from None

    def build(f):
        try:
            return builder(inp, st, client=a.client, project=a.project, agency=a.agency, fmt=a.format, fit=f, profile=profile, **extra)
        except assemble.ReserveError as e:   # an --add-slide id this deck's reserve does not hold: refused, never a deck without it
            raise SystemExit(f"refused: {e}") from None
    deck = build(fit)
    if fit:
        rep["stages"]["fit"] = {"source": "recorded", "produced_by": fit.get("produced_by"), **(fit.get("usage") or {})}
    elif a.live and profiles.runs(profile, "fit"):
        from . import stages
        got = _optional(a, rep, "fit", lambda: stages.fit(deck, inp, profile))   # package 03: no answer after retries, the deck is built without it
        if got:
            fit, usage = got
            fit["usage"] = usage
            fp.write_text(json.dumps(fit, indent=1, ensure_ascii=False))
            rep["stages"]["fit"] = {"source": "live", **usage}
            deck = build(fit)
    else:
        rep["stages"]["fit"] = {"source": "missing"}
    deck["meta"]["audience"] = a.audience
    if kind == "investor":   # a slide with no source is held behind the Appendix: its question card joins the supply cards
        have = {c["id"] for c in supply}
        rep["supply_questions"] = supply + [c for c in intake.gap_questions(assemble.investor_gaps(deck)) if c["id"] not in have]
    rep["confirm"] = intake.confirm_summary(deck, intake.stamp_confirm(deck, inp))   # what to confirm, and how much a person has verified or supplied
    _stamp_type(deck, profile, choice, a.format)
    if lineup_ask or rep.get("write_slides") or rep.get("lineup_left_out"):   # deck-lineup-ui: the line-up presented, the person's, the slides they had written
        deck["meta"]["lineup"] = {"lineup": list(profile.get("lineup") or []), **({"by": lineup_ask["by"], "at": lineup_ask["at"]} if lineup_ask else {}),
                                  **({"written": rep["write_slides"]} if rep.get("write_slides") else {}),
                                  **({"left_out": rep["lineup_left_out"]} if rep.get("lineup_left_out") else {})}
    size = _resolve_size(a, deck, deck_ctx, rec, answers)
    if size != spec.SIZE_DEFAULT:   # the report names the size only when it is not 16:9
        rep["size"] = dict(deck["meta"]["preferences"]["size"])
    if rec and "recipe" in rep:
        rep["recipe"]["size"] = {"value": rec["size"], "applied": (deck["meta"].get("preferences") or {}).get("size", {}).get("source") == "recipe"}
    brand = None
    if a.brand:   # colours, fonts and logos: the logo files are read here so the deck carries them
        brand = json.loads(a.brand.read_text())
        for k in ("logo_dark_svg", "logo_light_svg"):
            if brand.get(k) and Path(brand[k]).expanduser().exists():
                brand[k] = Path(brand[k]).expanduser().read_text()
        for k in ("logo_dark_png", "logo_light_png"):
            if brand.get(k):
                brand[k] = str(Path(brand[k]).expanduser())
    _stamp_look(a, deck, brand, rep, deck_ctx, profile)
    ep = a.stages / "e_copy.json"   # stage e: tighten over-budget presented slides; recorded edits are re-applied by title
    if ep.exists():
        ecopy = json.loads(ep.read_text())
        rep["stages"]["e"] = {"source": "recorded", "produced_by": ecopy.get("produced_by"), **(ecopy.get("usage") or {})}
    elif a.live and profiles.runs(profile, "e"):
        from . import stages
        from . import less_text as _lt   # noqa: PLC0415
        lean_e = not a.no_layout_plan and _lt.lean_applies(deck, _density_level(a, deck_ctx, size, rec)[0])   # package 33: the lean caps are the budget
        got = _optional(a, rep, "e", lambda: stages.copy(deck, inp, profile, lean=lean_e))   # package 03: no answer after retries, slides keep their words
        ecopy = None
        if got:
            ecopy, usage = got
            ecopy["usage"] = usage
            ep.write_text(json.dumps(ecopy, indent=1, ensure_ascii=False))
            rep["stages"]["e"] = {"source": "live", **usage}
    else:
        ecopy = None
        rep["stages"]["e"] = {"source": "missing"}
    if ecopy:
        rep["stages"]["e"]["applied"] = assemble.apply_copy(deck, ecopy.get("edits") or [])
        if ecopy.get("narrowed"):   # headline narrowing: a recorded e_copy.json without it changes nothing
            rep["stages"]["e"]["narrowing"] = assemble.apply_narrowing(deck, ecopy["narrowed"])
    from . import slide_edit as _se   # noqa: PLC0415
    deck.setdefault("meta", {})["slide_keys"] = _se.slide_keys(deck)   # each slide's identity across builds, before any person's words (G3 61/62)
    if a.slide_level:   # package 67: Make this slide again and Move to appendix, over stage e's words and before every later check
        from . import slide_level   # noqa: PLC0415
        rep["slide_level"] = slide_level.run(a.slide_level, deck, a.stages, live=a.live, profile=profile)
    _red_team(a, deck, inp, profile, rep)
    _stamp_pinned(a, deck, deck_ctx)   # a slide the person pinned is left as it is (stamped again, the same, before the plan)
    said = assemble.say_once(deck, assemble.spare_lines(st, inp))   # owner, 2026-12-10: after stage e and the red team, no slide says one sentence twice (every type)
    if said:
        rep["said_once"] = said
    if spec.FINISH:   # finish fixes: stage e's and the red team's words pass the same annotation rule as the build's (notes, never the slide)
        from . import finish as _finish   # noqa: PLC0415
        moved = _finish.annotations_to_notes([deck["slides"][x] for x in deck["order"]])
        if moved:
            deck["meta"].setdefault("finish", {})["annotations_after_copy"] = moved
    if spec.PITCH_READY and kind != "investor":   # pitch-ready: evidence on the argument, a real cover, the needs-a-person list, no internal code
        from . import pitch_ready   # noqa: PLC0415
        bmeta = None
        if a.brief and a.brief.suffix == ".json" and a.brief.exists():
            try:
                bmeta = json.loads(a.brief.read_text()).get("meta")
            except ValueError:
                bmeta = None
        rep["pitch_ready"] = pitch_ready.apply(deck, inp, st, client=a.client, project=a.project, agency=a.agency,
                                               brief_meta=bmeta if isinstance(bmeta, dict) else None)
    if kind == "investor":   # UAT 2026-12-10: a slide the founders fill, or one held until they do, is on what needs you with its question
        from . import pitch_ready as _pr   # noqa: PLC0415
        if _pr.reserve_rule(deck):
            _pr.needs_person(deck)
    needs = _unplaced_needs(st) if kind != "investor" else []   # package 19: a message line no work carries is a person's to place, never dropped
    needs = _honest_messages(deck, needs)   # deck-carry: one a slide says in the brief's words is carried; the rest no slide claims
    if needs:
        rep["needs_you"] = [*rep.get("needs_you", []), *({"kind": "message_unplaced", **n} for n in needs)]
        if spec.PITCH_READY:   # on the needs-a-person list (the appendix slide and the cover's notes)
            pitch_ready.list_lines(deck, [n["text"] for n in needs], kind="message_unplaced")
        _hold_unplaced_in_coverage(deck, needs)
    from . import figures   # the figure guard: a number no input states never reaches a slide (stage b and d's figures rule, backstopped)
    cut = figures.guard(deck, inp)   # after pitch-ready, so a figure its evidence pass licenses stays
    if cut:
        rep["figures_removed"] = cut
        if spec.PITCH_READY and kind != "investor":   # and on the needs-a-person list (cover notes and appendix)
            pitch_ready.list_removed_figures(deck)
    paged = assemble.paginate_sources(deck)   # a Sources table too long for one slide goes on as many pages as it needs
    if paged:
        rep["sources_pages"] = 1 + paged
    sources, held, plan_res, stale_gen, pview = {}, [], None, [], None
    if a.pictures or supplied:   # pictures that already exist: records and assets only; nothing is made, sent or spent
        try:
            if bound and bound["assets"]:
                images.register_assets(deck, bound["assets"])
            held = images.place_supplied(deck, supplied, images.deck_names(deck), sources)
            brief_doc = next((d for d, app in ((deck_ctx or {}).get("apps") or {}).items() if app == "ie.napkin.brief-maker"), None)
            bx = (images.brand_example_assets(_brand_examples(deck_ctx, placeable=False), a.stages)   # every file: the reference ones are counted
                  if a.pictures and _brand_examples(deck_ctx) and kind != "investor" else None)
            # deck-picture-controls: with the gap fill on and money under the cap, a repeated picture is released for a made one after the
            # binders ran (release_repeats), and given back if none is made: the check before the fill and the report agree
            fill_room = a.images == "auto" and a.pictures != "none" and _picture_room(a, inp, deck)[2]
            spare_reuse = not (bx and bx["pool"])   # Brand Clan examples wait: an unused example is shown before a Production picture repeats
            if prod or picker_src:   # after a person's own pictures (kept), before the empty slots and the image step (a filled or rights-pending slot is never planned)
                if picker_src:
                    rvw = json.loads(a.review.read_text()) if a.review else {}
                    rvw = rvw.get("review", rvw) if isinstance(rvw, dict) else {}   # the app's {review: ...} wrapper, or the bare object
                    swaps = {**prod_picker.choices_from_review(rvw), **prod_picks}
                    pres = prod_picker.run(deck, picker_src, a.stages, a.pictures, images.deck_names(deck), brief_doc, fetch=a.production_fetch,
                                           agent=a.production_agent, look=a.production_look, choices=swaps,
                                           relay=prod_picker.relay_for(a.stages) if picker_src.kind == "upstream" else None, spare_reuse=spare_reuse)
                    prod = images.load_production(a.stages)
                    for name, u in (("production_agent", pres["usage"]["agent"]), ("production_look", pres["usage"]["look"])):
                        if u:   # only on its flag: pulling itself never spends
                            rep["stages"][name] = {"source": "live", **u}
                    print(pres["card"] + (f"  ({pres['picker']['fetch']['refused']})" if pres["picker"]["fetch"]["refused"] else ""))
                else:
                    pres = images.bind_production(deck, prod, a.pictures, images.deck_names(deck), brief_doc, spare_reuse=spare_reuse)
                held = held + pres["held"]
                rep["production"] = {"project": (prod.get("project") or {}).get("id"), "offer_sha256": prod.get("offer_sha256"),
                                     "placed": pres["placed"], "held": len(pres["held"]), "kept": pres["kept"], "usd": 0,
                                     "key_visual": pres["master"]}
                if picker_src:
                    rep["production"].update(picker=pres["picker"], card=pres["card"])
            if bx is not None:   # deck-more-pictures: the Brand Clan's examples after Production, before territory frames and generation
                nb = images.place_brand_examples(deck, bx, a.pictures, images.deck_names(deck), reuse=False)
                if prod and a.pictures != "none":   # then a Production picture repeats, then an example repeats: an empty slot last
                    images.fill_spare(deck, prod, images.deck_names(deck), brief_doc, reuse=True)
                nb += images.place_brand_examples(deck, bx, a.pictures, images.deck_names(deck), reuse=True)
                rep["brand_examples"] = {"examples": len(bx["pool"]), "placed": nb, "reference_only": bx["reference"], "refused": bx["refused"]}
            if a.pictures:   # deck-types: the type's picture types narrow the empty slots when the person set no picture preference
                images.add_empty_slots(deck, a.pictures, rec["pictures"]["types"] if rec and not a.pictures_asked else None)
            review = json.loads(a.review.read_text()) if a.review else {}
            wrapped = isinstance(review, dict) and "review" in review
            review = review.get("review", review) if isinstance(review, dict) else {}
            terr = (st.get("c") or {}).get("territories") or []
            if spec.PICTURE_PLAN and a.images != "off":   # the picture plan: one scene brief per deck and the per-brief names (deck/scene.py)
                from . import scene as scn   # noqa: PLC0415
                evm = ""
                if a.evidence:
                    try:
                        evm = str(json.loads(a.evidence.read_text()).get("market") or "")
                    except (ValueError, OSError):
                        evm = ""
                deck["meta"]["scene"] = scn.scene_brief(inp, st, evm)
                deck["meta"]["scene_names"] = scn.names_for(inp, a.client, [a.project, a.agency])
            # deck-picture-controls: the person's Review actions on the pictures, the versions they picked, and the enough-pictures check
            refs_map = pc.slot_refs(deck, terr)
            pstore = pc.Store(a.pictures_store or a.images_cache or (a.stages / "images"))
            acts = pc.pending(review, refs_map, pstore)
            pc.apply_free(pstore, acts, deck, pc.library(deck, [a.stages]), prod, bx, images.deck_names(deck), a.stages)
            pc.place(deck, pstore, refs_map, a.stages)
            ptypes = rec["pictures"]["types"] if rec and not a.pictures_asked else None
            pgen = rec["pictures"]["generate"] if rec else "all"   # deck-type-flows step 6: an insight is wanted only where it can be made
            pre = pc.check(deck, a.pictures or "none", ptypes, pgen)
            released = {}
            if fill_room:
                released = pc.release_repeats(deck, pre["repeats"], pstore, refs_map)
                pc.ensure_slots(deck, pre["short"])
            short_keys = [refs_map[r] for r in pre["short"] if r in refs_map]
            paid = [x for x in acts if x["action"] in pc.PAID]
            if paid and a.images == "off":
                for x in paid:
                    pstore.messages[x["ref"]] = "Making pictures is off on this engine, so nothing was made or spent"
            xrefs = imagegen.production_refs(prod, a.stages) if a.images != "off" and ((fill_room and short_keys) or paid) else []
            if a.images != "off" and not a.no_layout_plan:   # package 49: no picture is planned or paid for where the slide cannot show it
                held = held + imagegen.hold_no_room(deck, terr, rec["pictures"]["generate"] if rec else "all", _room_plan(a, deck, deck_ctx, size, profile, rec))
            if a.images != "off":
                plan_res = _image_step(a, deck, inp, terr, review, wrapped, deck_ctx, rep, generate=rec["pictures"]["generate"] if rec else "all",
                                       only=short_keys, extra_refs=xrefs, acts=paid, store=pstore)
            gen = images.load_generated(a.stages) if a.pictures else None
            if gen:
                bound_gen = images.bind_generated(deck, gen, terr, images.deck_names(deck), imagegen.words_sha(deck))
                if bound_gen.get("stale"):
                    stale_gen.append({"check": "image_missing", "level": "warn", "slide": deck["order"][0],
                                      "message": f"{bound_gen['stale']} generated picture(s) were made for other words than this deck now has, so none was used: make them again from a card"})
            if released:   # a repeat the gap fill did not replace comes back: a repeat before an empty slot
                pc.restore_released(deck, released)
            pc.place(deck, pstore, refs_map, a.stages)   # the person's picks and Make final win over every binding
            pc.settle(deck, pstore, refs_map, pc.library(deck, [a.stages]))
            if plan_res and plan_res.get("panels"):   # package 47: a slot the plan could not fill gets a designed panel, never a hole
                imagegen.place_panels(deck, plan_res["panels"], a.stages)
            images.prune_assets(deck)
            stamped = images.stamp_review(deck, review, a.approver)
            hold = deck["meta"].get("style_hold") or (frames or {}).get("style_hold")   # one hold: a failed pack load (look stamping) or the frames plan's
            if hold:
                deck["meta"]["style_hold"] = hold
            images.stamp_preferences(deck, a.pictures or "creative_cover", label, a.approver, hold,
                                     ((frames or {}).get("style") or {}).get("hash") if hold else None,
                                     generated=a.images != "off" or a.picture_source == "generated", cap_usd=a.cap_usd)
        except images.ImageError as e:
            raise SystemExit(f"refused: {e}")
        if hold:
            print("style pack held: " + hold.get("reason", "the Style Pack could not be read") + " The build went on; the pictures keep the style they were made in.")
        if frames:
            deck["meta"]["built_from"] = {**deck["meta"]["built_from"], "territory_run": {
                "file": frames["run"]["file"], "sha256_12": frames["run"]["sha256_12"], "frames_version": frames.get("version"),
                "same_brief": frames["run"]["same_brief"]}}
        rep["pictures"] = {"slots": sum(1 for _ in images.image_slots(deck)), "drawn": len(images.drawn(deck, a.audience)), "held": held, "review": stamped,
                           "approval": images.approval_counts(deck, review, a.approver)}   # package 53: approved in place, and what a client file leaves out
        post = pc.check(deck, a.pictures or "none", ptypes, pgen)
        spent, cap, _ = _picture_room(a, inp, deck)
        auto = a.images == "auto"
        pwhy = _picture_why(deck, post, (rep.get("images") or {}).get("why") or {}, auto)
        rep["pictures"].update(wanted=post["wanted"], distinct=post["distinct"], repeats=post["repeats"], short=post["short"],
                               made=post["by_source"].get("generated", 0), spent_usd=round(spent, 2), cap_usd=round(cap, 2), auto=auto,
                               line=pc.line(post, spent, cap, auto, drafts=not pc.has_final(deck), why=pwhy), **({"why": pwhy} if pwhy else {}))
        panels = {f"{sid}.{n}": im.get("reason") for sid, n, im in images.image_slots(deck) if (im.get("from") or {}).get("kind") == "panel"}
        if panels:   # package 47: each designed panel, with why the picture was replaced
            rep["pictures"]["panels"] = panels
        stopped = ((rep.get("images") or {}).get("stopped_fill")) if auto else None
        if stopped:
            rep["pictures"]["stopped"] = stopped
        _raise_fields(rep["pictures"], _cap_raise(a, inp, deck), spent, cap, post.get("short"))   # deck-picture-rule: the raise, or its offer
        pview = pc.pictures_view(deck, pstore, refs_map, pc.library(deck, [a.stages]), post, spent=spent, cap=cap, auto=auto,
                                              on=a.images != "off", stopped=stopped,
                                              refs_count=len(xrefs) or (len(imagegen.production_refs(prod, a.stages)) if prod and a.images != "off" else 0))
        for ref, w in pwhy.items():   # each held or missing picture says why on its slot in Review
            if ref in pview["slots"] and not pview["slots"][ref].get("message"):
                pview["slots"][ref]["message"] = w
        pc.write_view(a.out, pview)
    else:   # deck-picture-rule (owner decisions 11 and 14): the enough-pictures check runs on every build and says what it found. Here no
        # picture was asked for, so it only counts (the deck is not touched): no slot is written, nothing is planned, sent or spent
        rep["pictures"] = _picture_check(a, inp, deck, "none" if kind == "investor" else (rec["pictures"]["on"] if rec else "creative_cover"),
                                         rec["pictures"]["types"] if rec and not a.pictures_asked else None, rec["pictures"]["generate"] if rec else "all")
    if a.images != "off" and plan_res:
        imagegen.mark_planned(deck, plan_res["plan"])
    rep["stages"]["assemble"] = {"secs": round(time.time() - t, 2), "model": None, "usd": 0}

    if a.clean_export and kind != "investor":   # the exported files carry no agency-only text: open items move to one appendix slide
        rep["export_clean"] = export_clean.scrub(deck)
    if a.clean_export:   # deck-more-pictures (decision 5): a Production picture flagged for a look is left out of an export, with why
        chk = images.hold_flagged_for_export(deck)
        if chk:
            rep.setdefault("pictures", {}).setdefault("held", []).extend(chk)
    plan_issues = []
    loop_on, policy, base_deck, pinned_ids, swaps, level, tm = False, None, None, set(), {}, None, None
    if not a.no_layout_plan:   # the layout plan (deck-layout-library): after stage e, the red team and the pictures, before validate
        from . import layouts
        t = time.time()
        lk = (deck_ctx.get("look") if isinstance(deck_ctx, dict) else None) or {}   # the document's look: density (a person's choice) and layouts (their swaps)
        level, dl = _density_level(a, deck_ctx, size, rec)
        if level:
            deck["meta"].setdefault("preferences", {})["density"] = {"level": level, "source": "person" if (a.density or dl or a.no_notes) else "default"}
        from . import less_text   # noqa: PLC0415
        lt_level = level if less_text.lean_applies(deck, level) else None   # deck-less-text: lean, not full, not A4 (owner decision 7)
        if lt_level:   # only a lean pitch says the insight's tension alone, the rest as the aside under it (same words)
            less_text.split_insight(deck, lt_level)
            less_text.split_routes(deck, lt_level)   # the routes slide: names on the slide, each route's line an aside the plan can move
        swaps = {k: v for k, v in (lk.get("layouts") or {}).items() if k in deck["slides"] and isinstance(v, str)}
        swaps.update(_review_layouts(a, deck))   # G3 57: the picks the page made (look.layouts), as the server forwards them
        for item in a.layout:
            sid_, _, lid_ = item.partition("=")
            if sid_ not in deck["slides"] or not lid_:
                raise SystemExit(f"--layout {item}: expected SLIDE=ID with a slide id of this deck")
            swaps[sid_] = lid_
        tm = (deck["meta"].get("preferences") or {}).get("text_mode")
        tm = tm.get("mode") if isinstance(tm, dict) else tm
        asked_tm = a.text_mode or (deck_ctx or {}).get("text_mode")
        if asked_tm in spec.TEXT_MODES:   # the person's choice (or the document's): condense lets the loop move points to the notes and shorten; absent: the loop does neither (a paid shorten needs the explicit choice) while the plan's density still moves points to the notes unless preserve
            tm = asked_tm
            deck["meta"].setdefault("preferences", {})["text_mode"] = {"mode": tm, "source": "person" if a.text_mode else "default"}
        _apply_slide_edits(a, deck, deck_ctx, rep)   # package 64: the person's words on built slides, before the plan, lean_cap, repair and validate
        pinned_ids = _stamp_pinned(a, deck, deck_ctx)
        loop_on = not a.no_repair and not a.no_qa and a.until is None and not web_render()
        policy = repair.load_policy(profile, a.repair_policy) if loop_on else None
        stop_for_shorten = loop_on and bool(policy["max_rounds"]) and repair.shorten_available(tm, a.audience, a.live, a.approve_shorten, a.stages, repair.approval_id(deck), (policy["shorten"] or {}).get("word_rule", "delete_only"))[0]
        if spec.LOOK_V3 and (a.pictures or supplied):   # deck-look step 7: measure where words may sit on the cover's and the idea's pictures (Pillow, free)
            from . import theme as _themes
            _th = _themes.get_theme(_themes.DEFAULT, deck["meta"].get("brand") or {})
            zones = images.solve_text_zones(deck, images.source_paths(deck, a.audience, [a.stages], sources), ink=_th.ink, paper=_th.on_dark, canvas=themes.canvas(size))
            if zones:
                rep["text_zones"] = {sid: z for sid, z in zones}
        base_deck = deck   # pictures are already bound here: the repair loop re-plans from this deck and never asks for a picture
        rprefs = {**_recipe_prefs(profile, a.format, lt_level), **_lean_prefs(profile)}   # deck-types: the recipe's layout preferences ({} with the flag off)
        replan = lambda d: layouts.plan(d, prefs={"density": level, "text_mode": tm, "repair": bool(stop_for_shorten), "notes": not a.no_notes, **rprefs}, swaps=swaps)   # noqa: E731
        deck, plan_issues, _pending = replan(base_deck)
        if layouts.unmade_planned(deck):   # slots planned for pictures nobody has paid for: back to empty (in the base deck too, so a repair round never plans them), then plan again without them (free, in code)
            imagegen.unplan(base_deck, rep.get("images") or {})
            deck, plan_issues, _pending = replan(base_deck)
        cut = lean_cap.trim(base_deck, deck, profile, tm) if kind != "investor" else []   # package 33: still over the lean caps after stage e and the plan
        if cut:   # whole bullets off the slide, each kept in the speaker notes; then planned again from the shortened base
            deck, plan_issues, _pending = replan(base_deck)
            rep["lean_cap"] = {"cut": len(cut), "slides": sorted({c["slide"] for c in cut}), "words": sum(c["words"] for c in cut)}
        fitted = []   # UAT 2026-12-10: still over its word budget (any density, any text mode but preserve; the loop's own notes rung needs
        for _pass in range(4 if kind != "investor" else 0):   # condense): the excess to the notes word for word, planned again; a later pass
            got = lean_cap.fit(base_deck, deck, profile, tm)   # takes what the plan kept (an aside its hole gate held, a headline's line)
            if not got:
                break
            fitted += got
            deck, plan_issues, _pending = replan(base_deck)
        if fitted:
            rep["word_fit"] = {"moved": sum(1 for c in fitted if c["words"]), "slides": sorted({c["slide"] for c in fitted}), "words": sum(c["words"] for c in fitted)}
        _record_layout_picks(deck, swaps)
        rungs = (deck["meta"].get("layout_plan") or {}).get("rungs", {})
        rep["layout_plan"] = {"secs": round(time.time() - t, 3), "rungs": rungs, "variety_swaps": (deck["meta"].get("layout_plan") or {}).get("variety_swaps", 0), "skipped": ["condense"]}
        rep["stages"]["layout_plan"] = {"secs": round(time.time() - t, 3), "model": None, "usd": 0}
        undrawn = layouts.undrawn(deck, a.audience)   # package 49: a picture made in an earlier build that its slide cannot show is said, never 'made' alone
        if undrawn and isinstance(rep.get("pictures"), dict):
            rp = rep["pictures"]
            rp["undrawn"] = undrawn
            rp["drawn"] = max(0, int(rp.get("drawn") or 0) - len(undrawn))
            more = f", {len(undrawn)} not drawn: {'its slide has no place for it' if len(undrawn) == 1 else 'their slides have no place for them'}"
            rp["line"] = (rp.get("line") or "Pictures:") + more
            if pview:
                pview["line"] = rp["line"]
                for ref, why in undrawn.items():
                    if ref in pview["slots"]:
                        pview["slots"][ref]["message"] = why
                pc.write_view(a.out, pview)
    else:   # no plan: a slot still planned for a picture nobody paid for goes back to empty here too, so deck.json holds no prompt or subject for it
        from . import layouts
        _apply_slide_edits(a, deck, deck_ctx, rep)   # package 64: validate reads the person's words with no plan too
        if layouts.unmade_planned(deck):
            imagegen.unplan(deck, rep.get("images") or {})
    _graphics_pick(a, deck, profile, rep)   # deck-looks: Claude's graphic choice per slide (stage v), checked; the keyword rules otherwise
    if base_deck is not None and base_deck is not deck:   # a repair round re-plans from the base deck: it keeps the checked choice too
        for sid, s_ in deck["slides"].items():
            if s_.get("graphic") and sid in base_deck["slides"]:
                base_deck["slides"][sid]["graphic"] = dict(s_["graphic"])
    cited = assemble.cite_stated_figures(deck, inp)   # UAT G6 110: a figure the person stated in the prompt is cited to it, never 'no source'
    if cited:
        rep["prompt_figures_cited"] = cited
    scrubbed = assemble.scrub_banned(deck)   # UAT 2026-12-10: a brief's banned phrase is on no slide, appendix or note, even quoted
    if scrubbed:
        rep["banned_scrubbed"] = scrubbed
    from . import mockup   # noqa: PLC0415
    logo = mockup.carry_logo(deck)   # a 'show the logo' mandatory: met by the Brand Clan logo on every execution's mock-up
    if logo:
        rep["logo_mandatory"] = logo
    aud = mockup.carry_audience(deck, a.audience)   # an audience requirement the presented insight or audience slide states on screen
    if aud:
        rep["audience_carried"] = aud
    t = time.time()
    findings = validate.run(deck, inp, a.audience) + stale_gen
    for x in plan_issues:   # the six slot and layout names, warn (slot_missing on a required slot: error)
        findings.append({k: v for k, v in (("check", x["check"]), ("level", x["level"]), ("slide", x["slide"]), ("slot", x.get("slot")),
                                           ("message", x["message"]), ("evidence", x.get("evidence"))) if v is not None})
    rep["validation"] = validate.summary(findings, deck)
    ws = validate.weight_share_report(deck)   # the buyer's weights against the words spent on each criterion: record only
    if ws["rows"]:
        rep["weight_share"] = ws
    relay = validate.relay_test(deck)   # record only: no model, never blocks
    if relay:
        rep["relay_test"] = relay
    if deck["meta"].get("insight"):
        rep["insight"] = {**deck["meta"]["insight"], "candidates": len(deck["meta"].get("insight_candidates") or [])}
    rep["stages"]["validate"] = {"secs": round(time.time() - t, 2), "model": None, "usd": 0}
    if kind != "investor":   # owner decision 3: every error but an unsourced number is a needs-you item, not a reason to hold the file back
        _errors_to_needs(deck, findings)
        lean_cap.sync_needs(deck, findings, profile)   # package 33: a slide still over its lean caps is one 'too long' line, never a failure
    (a.out / "deck.json").write_text(json.dumps(deck, indent=1, ensure_ascii=False, default=str))
    if "reserve" in deck:   # the ten-slide cap: the slides held as data, beside the deck (a person asks for one by its id: --add-slide)
        (a.out / "reserve.json").write_text(json.dumps({"present": deck["meta"].get("present"), "reserve": deck["reserve"]}, indent=1, ensure_ascii=False, default=str))
    elif (a.out / "reserve.json").exists():   # a full deck, or the cap off: an earlier build's reserve is not this deck's
        (a.out / "reserve.json").unlink()
    _write_working_files(a.out, deck, findings)   # the reserve rule: the requirement coverage and the needs-you list as files, never slides
    (a.out / "validation.json").write_text(json.dumps(findings, indent=1, ensure_ascii=False))
    if spec.SHOW_WORK and kind != "investor" and (st.get("d") or {}).get("campaign_line"):   # the concept pack beside the deck (deck/concept_pack.py)
        from . import concept_pack   # noqa: PLC0415
        pack = concept_pack.build(st, deck)
        concept_pack.write(pack, a.out)
        rep["concept_pack"] = {"files": ["concept_pack.json", "concept_pack.md"], "missing": pack["missing"], "checks": len(pack["checks"])}
    if a.until == "deck":
        rep["slides"] = len(deck["order"])
        rep["slides_by_status"] = {s: sum(1 for x in deck["slides"].values() if x["status"] == s) for s in ("from_source", "drafted", "needs_human")}
        return _stopped(a, rep, t0, "deck")

    if a.audience == "client" and WITHHOLD_FAILING_CLIENT and any(f["level"] == "error" and f["check"] in GATE_CHECKS for f in findings):   # an unsourced number: never written
        return _withheld(a, rep, deck, [f for f in findings if f["check"] in GATE_CHECKS], t0)

    pics, pic_findings, placed, icons = None, [], set(), {}
    if a.pictures or supplied or a.audience == "client":   # never ship what an earlier build left in a reused --out (a client folder above all)
        kept = []   # the cleared client logo (and its dark-ground treatment) are deck assets, not pictures: they outlive the wipe
        for aid in sorted(look.logo_asset_ids(deck)):
            lrec = (deck.get("assets") or {}).get(aid) or {}
            lfile = a.out / lrec["file"] if lrec.get("file") else None
            if lfile and lfile.is_file():
                kept.append((lfile, lfile.read_bytes()))
        images.wipe_outputs(a.out)
        for lfile, lbytes in kept:
            lfile.parent.mkdir(parents=True, exist_ok=True)
            lfile.write_bytes(lbytes)
    if a.pictures or supplied:   # only what this audience draws is copied or derived: a client folder holds no byte of an unapproved picture
        try:
            pics = images.copy_assets(deck, a.out, a.audience, [a.stages], sources)
        except images.ImageError as e:
            raise SystemExit(f"refused: {e}")
    t = time.time()
    pptx = render_pptx.render(deck, inp, a.out / "deck.pptx", a.master, findings, animate=a.animate or spec.pptx_animate() or False, layouts_out=a.out / "layouts.json", pictures=pics, picture_findings=pic_findings, placed=placed,
                              notes=not a.no_notes, no_plan=a.no_layout_plan, icons=icons, clean=a.clean_export, protect=_protect_boxes(a, deck) if size != spec.SIZE_DEFAULT else None)
    if pic_findings:   # a slide drawn without its picture because it would not fit beside it: say so in the findings
        for f in pic_findings:
            f["slide_no"] = deck["order"].index(f["slide"]) + 1
        findings.extend(pic_findings)
        rep["validation"] = validate.summary(findings, deck)
        (a.out / "validation.json").write_text(json.dumps(findings, indent=1, ensure_ascii=False))
    rep["stages"]["render_pptx"] = {"secs": round(time.time() - t, 2), "model": None, "usd": 0}

    over: set = set()   # web render mode: the slides whose words do not fit (no repair loop takes them there)
    t = time.time()
    marks = []   # the slides the web deck's fit() is expected to mark over-full (the plan's no_fit: an estimate)
    render_web.render(deck, inp, a.out / "deck.html", findings, pictures=pics, placed=placed if pics else None, look=not a.no_layout_plan, icons=icons,
                      clean=a.clean_export, marks=marks)
    if a.hyperframes:
        render_hyperframes.render(deck, inp, a.out / "hyperframes", findings, builds=a.builds, pictures=pics, placed=placed if pics else None, look=not a.no_layout_plan)
    rep["stages"]["render_web"] = {"secs": round(time.time() - t, 2), "model": None, "usd": 0}

    web_only = web_render()
    if not web_only:
        t = time.time()
        (a.out / "deck.pdf").unlink(missing_ok=True)   # an earlier build's PDF must never pass for this deck's
        try:
            to_pdf(pptx, a.out)   # a private profile per call: a shared one made a second LibreOffice exit 0 with no PDF
            (a.out / "png").mkdir(exist_ok=True)   # pdftoppm overwrites by name; nothing is deleted
            subprocess.run(["pdftoppm", "-png", "-r", "60", str(a.out / "deck.pdf"), str(a.out / "png" / "slide")], check=True)
        except (subprocess.CalledProcessError, subprocess.TimeoutExpired, OSError) as e:
            _render_failed(a, rep, deck, t0, e)
        rep["stages"]["render_pdf_png"] = {"secs": round(time.time() - t, 2), "model": None, "usd": 0}
    else:
        rep["qa"] = NO_PPTX_CHECK
        over = {m["slide"] for m in marks}
        if not a.no_qa:   # the geometry checks need no PDF: text_overflow, word_break and min_font by estimate on the pptx (pixels skipped)
            t = time.time()
            qa = qa_render.run(pptx, None, a.out, findings, client=a.audience == "client" or a.clean_export)
            rep["qa_geometry"] = _qa_line(qa["summary"], len(deck["order"]))
            rep["stages"]["qa_render"] = {"secs": round(time.time() - t, 2), "model": None, "usd": 0}
            over |= {issues_mod.slide_id_of(n, deck) for n, fs in qa["slides"].items() if any(f.get("check") in WEB_FIT_CHECKS for f in fs)}

    # ---- stage h: rendered-slide QA (qa_render.py). It never blocks the build: a finding is only reported. ----
    if not a.no_qa and not web_only:
        t = time.time()
        client_file = a.audience == "client" or a.clean_export   # a file that is sent: the banned working words are an error on it
        qa = qa_seam(pptx, a.out / "deck.pdf", a.out, findings) if qa_seam else qa_render.run(pptx, a.out / "deck.pdf", a.out, findings, client=client_file)
        qa = repair.stamp_qa(a.out, qa)   # deck_sha: the hash of the deck.json these checks read (the same stamp in every round folder)
        rep["qa"] = _qa_line(qa["summary"], len(deck["order"]))
        rep["stages"]["qa_render"] = {"secs": round(time.time() - t, 2), "model": None, "usd": 0}
        print(rep["qa"])
        if loop_on:
            deck, findings, placed = _repair(a, inp, profile, deck, findings, qa, pics, placed, rep, base_deck, pinned_ids, swaps, level, tm, policy, pptx)
            if kind != "investor" and lean_cap.sync_needs(deck, findings, profile):   # package 33: the 'too long' lines as the loop left the slides
                (a.out / "deck.json").write_text(json.dumps(deck, indent=1, ensure_ascii=False, default=str))
                _write_working_files(a.out, deck, findings)
    # ---- end stage h ----
    from . import pitch_ready   # noqa: PLC0415
    if pitch_ready.sync_fit_needs(deck, over):   # a person's words that overfill a slide (never cut), and in web mode every slide that does not fit
        (a.out / "deck.json").write_text(json.dumps(deck, indent=1, ensure_ascii=False, default=str))
        _write_working_files(a.out, deck, findings)

    if spec.GRAPHICS:   # deck-graphics: what the FINAL render drew (after any repair round) and, for a deck with no chart or diagram, why
        from . import graphics   # noqa: PLC0415
        rep["graphics"] = graphics.report(deck, a.out / "layouts.json", a.out / "deck.pptx")
    if a.client_copy and a.audience != "client":   # package 54: beside the review files, the client copy (approved pictures only) when any is held back
        try:
            rep["client_copy"] = _client_copy(a, inp, deck, findings, sources)
        except images.ImageError as e:   # a picture file gone missing: no client copy, said, and the review files stand
            shutil.rmtree(a.client_copy, ignore_errors=True)
            rep["client_copy"] = {"same": False, "held": len(held_from_client(deck)), "files": [],
                                  "withheld": "The client copy could not be written: an approved picture's file is missing. Build again.", "error": str(e)[:300]}
    rep["slides"] = len(deck["order"])
    rep["slides_by_status"] = {s: sum(1 for x in deck["slides"].values() if x["status"] == s) for s in ("from_source", "drafted", "needs_human")}
    _close(a, rep, t0)
    print(json.dumps({k: rep[k] for k in ("slides", "slides_by_status", "validation", "wall_secs", "usd_total")}, indent=1))
    return rep


if __name__ == "__main__":
    main()
