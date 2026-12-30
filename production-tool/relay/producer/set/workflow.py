"""The set workflow (features/producer-run-host.clan): the Reader drafts the list of needs from every file, a Checker
compares it with the files, and a person approves it; then the Builder builds it stage by stage, in the order the
browser builds (contract SET_STAGES: site, ground, structures, inside, people, cameras). Every gate is measured by the
engine (its compile issues, and web/src/set/needs/check.ts over the list), never by the model. A Checker and a Critic
look at the work after the structures and at the end: their 'must' points go back to the Builder, at most twice;
their 'could' points go to the person and never start a round (owner, 2026-12-30)."""

from __future__ import annotations

from ..workflow import Approval, Look, Measure, Review, Step, Workflow
from .engine import Engine
from .tools import NAMES, STAGES
from .workspace import NEEDS

STAGE_WORDS = {"site": "the site's size, access, paths and fences, and the ground as it is (areas, existing buildings, keep-outs)",
               "ground": "the ground and services (trackway, ground mats, power, water)", "structures": "the structures (stages, tents, "
               "arches, toilet blocks, bars)", "inside": "what stands inside the structures (rows, stalls, tables)",
               "people": "the people, the signs and the dressing", "cameras": "the cameras"}
OPEN = ("missing", "partly")

READ_TASK = """Read every page of every file of this job (list_files, then open_page for each page; search_files and compare_sources help). Then write the list of what the set needs with write_needs: one line for each thing to build, with its numbers (count, sizes in metres, height), the stage it is built in, and the file and page it comes from.
- A line is a need (something to build), a rule (something every stage must keep to, such as a height limit), cannot (a set does not hold it) or conflict (the files disagree: say what each says; the person chooses).
- Take numbers from the files. When files disagree, write a conflict line, never your own choice. Do not invent what no file says.
- The person approves the list before anything is built, and only they change it after that."""

BUILD_TASK = """Build this stage of the set: {words}. Build every line of this stage on the approved list (measure_needs with stage {stage} shows them and what is missing), at the sizes, counts and places the lines give.
- kit_kinds says what a kind takes. try_change is a dry run; change_set makes the change, all of it or none.
- Never move or remove what a person pinned. Remove only what this run made. Leave other stages' lines to their stage.
- Say which items stand for a line with meets, when their names do not say it.
- Clear the engine's errors (check_set) before you finish."""

CAMERAS_EXTRA = "\nWhen the list asks for no camera and the set has none, add three: one that shows the whole site from above at an angle, one at eye level at its main entrance, one at eye level in its main part."

CHECK_NEEDS = "Compare each line of the list with the files, line by line: a number that is not what the file says, a line no file supports, something a file asks for that is missing, two files that disagree where the list does not say so. Use must for what is wrong or missing, could for what would be better."
CHECK_SET = "Compare the set with the approved list and the files: measure_needs, check_set, read_item. Hand over what is wrong or missing in the set. Use must for what is wrong or missing, could for what would be better."
CRITIC_SET = "Look at the set as the client would, against your own documents only. Hand over what you would send back: must for what you would not accept, could for what would be better."
FINAL_TASK = "Put right what was found, without moving anything pinned and without changing what the list asks for."


def needs_shown(view: dict) -> list[dict]:
    """The list as the person approves it, in order: what each line asks and where it comes from (never which items stand
    for it, which the Builder keeps)."""
    lines = sorted((view.get("requirements") or {}).items(), key=lambda kv: (kv[1].get("rank", ""), kv[0]))
    keep = ("what", "type", "stage", "basis", "kind", "count", "w", "d", "h", "qty", "unit", "at", "places", "points", "why", "settled")
    return [{"id": lid, **{k: r[k] for k in keep if k in r},
             "from": [f"{s.get('name')}, {s.get('where')}" for s in r.get("sources") or []]} for lid, r in lines]


def set_workflow(engine: Engine) -> Workflow:
    def measure(view, stage=None):
        return engine.call("measure", set=view, **({"stage": stage} if stage else {}))

    def errors(view) -> Measure:
        n = engine.call("check", set=view)["counts"]["error"]
        return Measure("The engine finds no errors in the set", n == 0, n, 0)

    def read_all(look: Look) -> list[Measure]:
        out = []
        for fid, pages in look.files.items():
            seen = look.opened.get(fid, set())
            out.append(Measure(f"Every page of {fid} was read", seen >= set(range(1, pages + 1)), len(seen & set(range(1, pages + 1))), pages))
        lines = list((look.view.get("requirements") or {}).items())
        out.append(Measure("The list has a line to build", any(r.get("type") == "need" for _, r in lines),
                           sum(r.get("type") == "need" for _, r in lines), "1 or more"))
        unsourced = [lid for lid, r in lines if not any(s.get("file") in look.files and 1 <= (s.get("page") or 0) <= look.files[s["file"]]
                                                         and s["page"] in look.opened.get(s["file"], set()) for s in r.get("sources") or [])]
        out.append(Measure("Every line names a page of a file that was read", not unsourced, unsourced[:20], []))
        return out

    def approved(look: Look) -> list[Measure]:
        return [Measure("A person approved the list of needs", NEEDS in look.approved)]

    def stage_gate(stage: str):
        def gate(look: Look) -> list[Measure]:
            m = measure(look.view, stage)
            out = [Measure(f"{x['what']}: {x['why']}", x["status"] not in OPEN, x["status"], "met")
                   for x in m["lines"] if x["type"] == "need"]
            if stage == "site":
                out.append(Measure("The site is as big as the list needs", m["site_needed"] is None, look.view["site"], m["site_needed"]))
            if stage == "cameras":
                n = len(look.view.get("cameras") or {})
                out.append(Measure("The set has a camera", n > 0, n, "1 or more"))
            return [*out, errors(look.view)]
        return gate

    def to_do(stage: str):
        def when(look: Look) -> bool:
            m = measure(look.view, stage)
            if any(x["type"] == "need" and x["status"] in OPEN for x in m["lines"]):
                return True
            if stage == "site" and m["site_needed"] is not None:
                return True
            return stage == "cameras" and not look.view.get("cameras")
        return when

    def whole(look: Look) -> list[Measure]:
        m = measure(look.view)
        return [*(Measure(f"{x['what']}: {x['why']}", x["status"] not in OPEN, x["status"], "met")
                  for x in m["lines"] if x["type"] == "need"), errors(look.view)]

    def as_built(view: dict) -> dict:
        v, m = engine.call("view", set=view), measure(view)
        return {"site": v["site"], "items": v["items"], "cameras": v["cameras"], "issues": v["issues"],
                "needs": [{k: x.get(k) for k in ("id", "what", "status", "why", "items")} for x in m["lines"]]}

    builds = ("change_set", *NAMES)
    steps = [Step("needs", READ_TASK, read_all, role="reader", tools=("write_needs", "set_overview", "kit_kinds", "measure_needs"),
                  review=Review(needs_shown, checker=CHECK_NEEDS), approval=Approval(NEEDS, needs_shown))]
    for stage in STAGES:
        steps.append(Step(stage, BUILD_TASK.format(words=STAGE_WORDS[stage], stage=stage) + (CAMERAS_EXTRA if stage == "cameras" else ""),
                          stage_gate(stage), needs=approved, tools=builds, when=to_do(stage),
                          review=Review(as_built, checker=CHECK_SET, critic=CRITIC_SET) if stage == "structures" else None))
    steps.append(Step("review", FINAL_TASK, whole, needs=approved, works=False, tools=builds,
                      review=Review(as_built, checker=CHECK_SET, critic=CRITIC_SET)))
    return Workflow("set", tuple(steps))
