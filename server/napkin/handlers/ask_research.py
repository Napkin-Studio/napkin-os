"""ask_research@1 — a person's question about the research, answered in the section it was
asked in, about the fact or finding it was asked from when `about` names one; jev decides
whether the facts already here answer it or the researchers search (long task)."""

from ..pipeline.ask import Asker, check_ask_id, check_material, validate

NAME, TASK, VERSION, KIND, CAPABILITY_MAJOR = "ask_research", "ask_research", "1.0", "long", 1


def prepare(req, caps, settings):
    question, lens, about = validate(req.clan, req.inp)
    # ask_id: a question already in the document asked again (one the run could not answer in time)
    aid = check_ask_id(req.clan, req.inp.get("ask_id"))
    # material_id: a file the person added for this question (Add supporting material): the search reads it
    material = check_material(req.clan, req.inp.get("material_id"))
    a = Asker(req.doc, req.base, req.clan, req.handler, caps, question, lens, settings,
              attachments=req.inp.get("attachments") or [], about=about, aid=aid, material_id=material)

    def work():
        return a.run(progress=lambda done: caps.jobs.progress(done))
    return 2, work
