"""Lean word caps and findings; synthetic text only."""
from deck import issues, repair, spec, validate
from deck.inputs import Inputs


def _inp():
    return Inputs(brief={}, how_to_win={}, open_questions=[], facts={}, findings={})


def _deck(type_="insight", density="lean", title="Short title", blocks=None):
    slide = {"type": type_, "section": "Test", "title": title, "blocks": blocks or [], "claims": [],
             "visual": {}, "status": "drafted", "requirements": []}
    return {"meta": {"format": "pitch", "preferences": {"density": {"level": density}}},
            "requirements": {}, "order": ["s01"], "slides": {"s01": slide}}


def _findings(deck, profile=None):
    return validate.run(deck, _inp(), profile=profile)


def test_each_new_check_fires_only_for_presented_lean_slides():
    d = _deck(title="one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen",
              blocks=[{"kind": "text", "text": "one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty twentyone twentytwo twentythree"},
                      {"kind": "text", "text": "one two three four five six seven eight nine ten eleven twelve fourteen"}])
    names = {f["check"] for f in _findings(d)}
    assert {"lean_words", "paragraph", "title_words"} <= names
    for density in ("standard", "detailed"):
        assert not {"lean_words", "paragraph", "title_words"} & {f["check"] for f in _findings(_deck(density=density, title=d["slides"]["s01"]["title"], blocks=d["slides"]["s01"]["blocks"]))}
    functional = _deck(type_="close", blocks=[{"kind": "text", "text": " ".join(["word"] * 80)}])
    assert not {"lean_words", "paragraph", "title_words"} & {f["check"] for f in _findings(functional)}


def test_moved_words_are_excluded_from_word_budget_and_new_checks():
    d = _deck(blocks=[{"kind": "text", "text": " ".join(["word"] * 40)}])
    sl = d["slides"]["s01"]
    sl["layout"] = {"blocks_sha": spec.blocks_sha(sl), "fit": {"moved": [{"block": 0, "item": None, "sha": "000000000000", "refs": []}]}}
    findings = _findings(d)
    assert not {"word_budget", "lean_words", "paragraph"} & {f["check"] for f in findings}


def test_profile_recipe_lean_override_changes_budget():
    profile = {"recipe": {"density": {"lean": {"insight": {"title": 2, "body": 3, "block": 2}}}}}
    assert spec.lean_budget("insight", profile) == {"title": 2, "body": 3, "block": 2}
    d = _deck(blocks=[{"kind": "text", "text": "one two three four"}])
    assert "lean_words" not in {f["check"] for f in _findings(d)}
    assert "lean_words" in {f["check"] for f in _findings(d, profile)}


def test_full_and_a4_keep_detailed_word_rules_even_if_metadata_says_lean():
    for meta in ({"format": "full"}, {"preferences": {"density": {"level": "lean"}, "size": {"canvas": "a4"}}}):
        d = _deck(blocks=[{"kind": "text", "text": " ".join(["word"] * 40)}])
        d["meta"].update(meta)
        names = {f["check"] for f in _findings(d)}
        assert "word_budget" not in names
        assert not {"lean_words", "paragraph", "title_words"} & names


def test_new_findings_are_minor_and_repair_rows_exist():
    for check in ("lean_words", "paragraph", "title_words"):
        assert issues.severity(check, "warn") == "minor"
    expected = ("overflow_to_notes", "switch_layout", "shorten", "needs_human")
    assert repair.ACTION_MAP["lean_words"]["rungs"] == expected
    assert repair.ACTION_MAP["paragraph"]["rungs"] == expected
    assert repair.SENTENCES["needs_human"] == "the slide still says more than one thing: shorten the line or split the slide"
