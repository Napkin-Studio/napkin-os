"""check_client_brief@1 — Brief Maker's client mode: the brief a brand director is writing, judged as an agency
would read it (feature brief-client-mode, middleware-api.md §10.17). Short: one reply, no job, no change to the
document. At most one model call, the BetterBriefs scorecard, and only with input.score; the questions are by
rule (brief/client_brief.py)."""

from ..brief import client_brief

NAME, TASK, VERSION, KIND, CAPABILITY_MAJOR = "check_client_brief", "check_client_brief", "1.0", "short", 1


def run(req, caps):
    """-> (result, change, hits). The scorecard reads only the brief being written (a CaptureView: no
    retrieval, research or layers), and nothing is written: the page keeps the draft itself."""
    return client_brief.check(caps.capture_view(), req.inp), None, []
