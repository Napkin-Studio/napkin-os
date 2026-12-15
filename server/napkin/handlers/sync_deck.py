"""sync_deck@1 — Deck Maker: write the deck engine's real state into the document, read-only (middleware-api.md §12, deck-simple-page).

Middleware jobs live in its memory, so after a restart a page polling ``job_status`` gets ``unknown_job`` while the engine kept the run
(its current.json). This task reads ``GET /run/<doc>`` once and returns the change a build's poll would write: the run's state (gate,
building, failed, done), its stages, gate and agent, and the built deck. It never posts to the engine: no segment starts and nothing is
spent. With a build_deck job of the document still running here, the app answers that job instead (app.py), so the two never race."""

from ..deck import engine as eng
from ..deck import job as deck_job
from ..util import TaskError

NAME, TASK, VERSION, KIND, CAPABILITY_MAJOR = "sync_deck", "sync_deck", "1.0", "deck_sync", 1


def run(req, caps, settings, jid):
    """-> (result, change). A 503 with no engine; the engine's own refusal or silence as its error, never a made-up state."""
    port = eng.port_for(settings)
    if port is None:
        raise TaskError(503, "engine_unavailable", "no deck engine is configured for this middleware (NAPKIN_DECK_ENGINE_URL)")
    try:
        return deck_job.sync(req, caps, port, jid)
    except eng.EngineError as e:
        raise TaskError(e.status if 400 <= e.status < 500 else 502, e.etype, e.message) from e
