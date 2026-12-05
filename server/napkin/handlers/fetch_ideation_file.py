"""fetch_ideation_file@1: hand the app a finished file of its Ideation document (docs/contracts/ideation.md, middleware-api.md §13a).

The same delivery path as ``fetch_territories_file`` (the files registered through ``territories/delivery``: the campaigns' board, the
one-pagers, the JSON read the routes, which an Ideation document keeps in Territories' shape). It writes nothing to the document."""
from __future__ import annotations

from . import fetch_territories_file as _T

NAME, TASK, VERSION, KIND, CAPABILITY_MAJOR = "fetch_ideation_file", "fetch_ideation_file", "1.0", "territories_file", 1


def run(req, settings) -> dict:
    return _T.run(req, settings)
