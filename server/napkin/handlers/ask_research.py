"""ask_research@1 — a person's question about the research, answered in the section it was
asked in, about the fact or finding it was asked from when `about` names one; jev decides
whether the facts already here answer it or the researchers search (long task). The same question
that searched and found nothing does not search again on its own; `again: true` with a `hint` (where else
to look) searches again, leaving out the pages read before."""

from ..pipeline.ask import Asker, check_again, check_ask_id, validate

NAME, TASK, VERSION, KIND, CAPABILITY_MAJOR = "ask_research", "ask_research", "1.0", "long", 1


def prepare(req, caps, settings):
    question, lens, about = validate(req.clan, req.inp)
    # ask_id: a question already in the document asked again (one the run could not answer in time)
    aid = check_ask_id(req.clan, req.inp.get("ask_id"))
    # again: search though the same question found nothing before; hint: where else to look
    again, hint = check_again(req.inp)
    a = Asker(req.doc, req.base, req.clan, req.handler, caps, question, lens, settings,
              attachments=req.inp.get("attachments") or [], about=about, aid=aid, again=again, hint=hint)

    def work():
        return a.run(progress=lambda done: caps.jobs.progress(done))
    return 2, work
