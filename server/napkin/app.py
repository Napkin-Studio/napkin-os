"""The FastAPI app: `POST /v1/tasks`, `GET /healthz` (napkin.middleware/1).

    cd server && uv run python -m napkin.app          # http://127.0.0.1:8795/v1/tasks

Scope comes from auth (in development: the fixed tenant in configuration) and
is reported in `trace.scope`; a request that names a scope is refused (M3).
Every error is `{"error": {"type", "message"}}` with the contract's status,
and a message never carries request content. Never a 200 with a fallback.
"""

from __future__ import annotations

import contextlib
import json
import os
import logging
import threading

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse

from . import API, backend, metrics, registry, runlog, set_model_wire
from .capabilities import Capabilities
from .config import Settings
from .doc import STAGES
from .jobs import JobStore, LongJob
from .layers.http import HttpLayerStore
from .layers.pg import PgLayerStore
from .model import ModelPort, build_wire
from .model_routes import Routes
from .research import ResearchPort
from .websearch import web_research
from .retrieval import RetrievalPort
from .spend_report import SpendReporter
from .util import TaskError, bad, iso

log = logging.getLogger("napkin.app")
MAX_BODY = 64 * 1024 * 1024


class Req:
    """What a handler is given: the document id and version, the request's
    clan (already scoped by the host), the task input and its own handler id."""

    def __init__(self, doc, base, clan, inp, handler, production_assets=None):
        self.doc, self.base, self.clan, self.inp, self.handler = doc, base, clan, inp, handler
        # napkin-web's server-set {base, pass} for reading the person's Production pictures (build_deck only; a secret: never logged or stored)
        self.production_assets = production_assets


class Middleware:
    def __init__(self, settings: Settings, model_client=None, research_port=None, layer_store=None,
                 retrieval_port=None, model_transport=None, jev_port=None):
        """Each port from configuration (peripherals.md §7); the keyword
        arguments replace one with a test double."""
        self.settings = settings
        runlog.configure(settings.runlog_dir, settings.runlog_bodies, os.environ.get("NAPKIN_PRICES"))
        self.resolved = registry.resolve_at_startup(settings.pipelines)
        wire = model_client if hasattr(model_client, "send") and hasattr(model_client, "api") else \
            build_wire(settings, client=model_client, transport=model_transport)
        set_model_wire(wire.api)
        try:
            routes = Routes(wire.api, settings.model, settings.vision_model, settings.model_routes)
        except (OSError, ValueError) as e:
            raise SystemExit(f"NAPKIN_MODEL_ROUTES: {e}") from None
        self.model_port = ModelPort(wire, settings.model, settings.model_timeout, vision_model=settings.vision_model,
                                    routes=routes)
        if research_port is None and settings.research_url:
            research_port = ResearchPort(settings.research_url, settings.research_timeout,
                                         token=settings.research_token)
        elif research_port is None and settings.research_web:
            research_port = web_research(settings, self.model_port)
        self.research_port = research_port
        if retrieval_port is None and settings.retrieval_url:
            retrieval_port = RetrievalPort(settings.retrieval_url, settings.retrieval_token, settings.retrieval_timeout)
        self.retrieval_port = retrieval_port
        self.jev_port = jev_port
        if self.jev_port is None and settings.jev_api_key:
            from .jev import JevPort
            try:
                self.jev_port = JevPort(settings.jev_api_key, settings.jev_model, settings.jev_base_url)
            except Exception as e:  # noqa: BLE001 - no jev: the check loop goes on unchecked
                log.warning("jev not available: %s", e)
        if layer_store is None:
            if settings.layers_url:
                layer_store = HttpLayerStore(settings.layers_url, settings.layers_token, settings.layers_timeout)
            elif settings.layers_dsn:
                try:
                    layer_store = PgLayerStore(settings.layers_dsn, settings.layers_agency_dsn,
                                               settings.layers_agency_dsns, settings.layers_timeout)
                except ValueError as e:
                    raise SystemExit(f"NAPKIN_LAYERS_DSN: {e}") from None
            else:
                raise SystemExit("NAPKIN_LAYERS_URL or NAPKIN_LAYERS_DSN is required: the knowledge layers are "
                                 "a service (napkin.layers/1) or, in process, their Postgres databases")
        self.layer_store = layer_store
        self.jobs = JobStore()
        self.spend = None
        if settings.usage_url and settings.usage_key:
            self.spend = SpendReporter(settings.usage_url, settings.usage_key)
            self.spend.start()
        self.research_sem = threading.Semaphore(max(1, settings.research_concurrency))
        self.model_sem = threading.Semaphore(max(1, settings.model_concurrency))

    def report(self, caps: Capabilities, jid: str, task: str, token: str | None, job=None):
        """A job that spends has been accepted: with reporting on and a scope on the request, hand it to the spend
        report. Its run log's end posts the final figure at once; `job` (when it has a state) lets the report see an end
        the run log does not write (a job cancelled before it began)."""
        if self.spend is not None and token:
            caps.spend_token = token
            self.spend.track(token, jid, task, caps, job)
            caps.runlog.on_end = lambda: self.spend.finish(jid)

    def shutdown(self):
        """The middleware is stopping (a deploy's SIGTERM, a restart): every job still unfinished dies with
        the process, since jobs live in its memory. Each is logged, and its run log ended `lost` with the
        stage it was in and what it was waiting on, so a job that vanished is never mistaken for one that hangs."""
        for job in self.jobs.running():
            try:
                rl = job.caps.runlog
                log.error("stopping with %s %s unfinished (%s) at stage %s, waiting on %s: it is lost", job.task,
                          job.id, job.state, rl.stage_name, rl.waiting_on())
                rl.lost("the middleware stopped (a deploy or a restart) while the job ran")
            except Exception:  # noqa: BLE001 - the shutdown goes on
                log.exception("shutdown: job %s could not be recorded", getattr(job, "id", "?"))

    def caps(self, handler: str) -> Capabilities:
        return Capabilities(handler=handler, scope=self.settings.scope, model_port=self.model_port,
                            research_port=self.research_port, layer_store=self.layer_store,
                            research_semaphore=self.research_sem, retrieval_port=self.retrieval_port,
                            model_semaphore=self.model_sem, jev_port=self.jev_port)

    # -- envelope -----------------------------------------------------------
    def trace(self, caps: Capabilities | None, hits=()) -> dict:
        ran = caps is not None and caps.model_ran()
        return {"scope": self.settings.scope, "backend": backend(),
                "model": caps.model.model_id if ran else None,
                "models": dict(caps.usage.by_model) if caps is not None else {},
                "hits": list({(h["id"], h["source"]): h for h in hits}.values()),
                "usage": caps.usage.as_dict() if caps is not None else {"input_tokens": 0, "output_tokens": 0}}

    def envelope(self, task, handler, job, result, change, caps, hits=()):
        return {"api": API, "task": task, "handler": handler, "job": job, "result": result, "change": change,
                "trace": self.trace(caps, hits)}

    def brief_envelope(self, job, change):
        """Brief Maker's replies (§10.6): the job's own task and handler, the
        stage, every field's state and worker, the proposals so far."""
        return self.envelope(job.task, job.handler, job.view(), job.result(), change, job.caps,
                             job.hits if job.state in ("done", "failed", "cancelled") else [])

    def brief_conflict(self, task, inp, scope, doc):
        """§10.11: one draft_brief or fix_parts at a time per document, and
        neither beside another brief job; a regenerate_field waits for them,
        or for a regenerate_field of the same field."""
        whole = ("draft_brief", "fix_parts")
        for j in self.jobs.unfinished(scope, doc, ("draft_brief", "regenerate_field", "fix_parts")):
            if task in whole or j.task in whole or j.field == inp.get("field"):
                raise TaskError(409, "job_state", f"a {j.task} job on this document is still running")

    def campaign_envelope(self, job, change):
        return self.envelope("start_campaign", job.handler, job.view(),
                             {"summary": job.summary(), "messages": job.messages(), "gaps": job.gap_list()},
                             change, job.caps,
                             job.hits if job.state == "done" else [])

    def cancel_deck(self, scope, doc, clan) -> dict:
        """cancel_deck (middleware-api.md §12): stop this document's Deck build without knowing its job id. Each unfinished build_deck
        job of the document is cancelled (it asks the engine to stop and goes on reading it until the segment has stopped); with none
        (the middleware restarted, or the page lost the job) the engine is asked directly. The reply is the job's, as cancel_job's is,
        or a finished short job carrying the engine's run as it stands. Writes nothing itself."""
        from .deck import engine as eng
        running = self.jobs.unfinished(scope, doc, ("build_deck",))
        for job in running:
            if job.cancel():
                log.info("%s %s cancelled (cancel_deck)", job.task, job.id)
        if running:
            return self.brief_envelope(running[0], running[0].reply_change(clan))
        port = eng.port_for(self.settings)
        if port is None:
            raise TaskError(503, "engine_unavailable", "no deck engine is configured for this middleware (NAPKIN_DECK_ENGINE_URL)")
        try:
            view = port.cancel(doc)
        except eng.EngineError as e:
            if e.status == 404:   # no run of this document on the engine: nothing to stop
                view = None
            else:
                raise TaskError(e.status if 400 <= e.status < 500 else 502, e.etype, e.message) from e
        state = (view or {}).get("state")
        summary = {"building": "Stopping: the step under way finishes first, then the build stops. What was written is kept.",
                   None: "Nothing is building on this document."}.get(state, "Nothing is building on this document.")
        caps = self.caps("cancel_deck@1.0")
        job = {"id": self.jobs.new_id(), "state": "done", "progress": {"done": 1, "total": 1}, "started_at": iso(), "finished_at": iso(), "error": None}
        result = {"summary": summary, "engine": {"state": state, "mode": (view or {}).get("mode"), "notices": list((view or {}).get("notices") or [])}}
        return self.envelope("cancel_deck", "cancel_deck@1.0", job, result, None, caps)

    # -- dispatch -----------------------------------------------------------
    def handle(self, body, spend_token: str | None = None) -> dict:
        """`spend_token`: napkin-web's opaque X-Napkin-Scope header, kept with every job that spends (never read)."""
        if not isinstance(body, dict):
            raise bad("the body must be a JSON object")
        if body.get("request_kind") != "middleware":
            raise bad("request_kind must be 'middleware'")
        payload = body.get("payload")
        if not isinstance(payload, dict):
            raise bad("payload must be an object")
        inp = payload.get("input", {})
        if not isinstance(inp, dict):
            raise bad("payload.input must be an object")
        clan = body.get("clan")
        if any(_has_scope(x) for x in (body, payload, inp, clan)):
            raise bad("scope is derived from auth and must not appear in the request (M3)")
        task = payload.get("task")
        if not isinstance(task, str) or not task:
            raise bad("payload.task is required")
        if task not in registry.TASKS:
            raise bad(f"unknown task '{task}'", "unknown_task")
        if not isinstance(clan, dict) or not isinstance(clan.get("id"), str) or not clan["id"]:
            raise bad("clan.id is required: a change is computed for one document")
        doc = clan["id"]
        scope = self.settings.scope
        if task == "cancel_deck":
            return self.cancel_deck(scope, doc, clan)
        if task in ("job_status", "cancel_job"):
            job = self.jobs.get(inp.get("job_id"), scope, doc)
            if task == "cancel_job":
                # A person stops the job; one already finished is left as it is.
                # The reply is the job's, as a poll's: what it sent before it
                # stopped, and the cancel, land with it.
                if job.cancel():
                    log.info("%s %s cancelled", job.task, job.id)
            if job.task == "start_campaign":
                return self.campaign_envelope(job, job.reply_change(clan))
            if getattr(job, "kind", None) in ("brief", "deck", "territories"):
                return self.brief_envelope(job, job.reply_change(clan))
            done = job.state == "done"
            return self.envelope(job.task, job.handler, job.view(),
                                 job.result if done else {"summary": _long_summary(job)},
                                 job.change if done else None, job.caps, job.hits if done else [])
        base = clan.get("version")
        if not isinstance(base, (str, int)) or isinstance(base, bool) or base == "":
            raise bad("clan.version is required: a change records the version it read")
        mod, handler = registry.resolve(task, clan)
        req = Req(doc, base, clan, inp, handler, payload.get("production_assets"))

        if mod.KIND == "answer":
            job = self.jobs.get(inp.get("job_id"), scope, doc)
            if job.task == "start_campaign":
                mod.answer(job, req)
                return self.campaign_envelope(job, job.reply_change(clan))
            if getattr(job, "kind", None) != "brief":
                raise TaskError(409, "job_state", "that job does not wait for answers")
            mod.answer(job, req)  # a brief job refuses (409) unless it is waiting for its intake answers
            return self.brief_envelope(job, job.reply_change(clan))
        if mod.KIND == "campaign":
            if self.jobs.unfinished_campaign(scope, doc):
                raise TaskError(409, "job_state", "a start_campaign job on this document is still running or "
                                                  "waiting for an answer; one composition of a document at a time")
            caps = self.caps(handler)
            jid = self.jobs.new_id()
            caps.bind_job(jid)
            job = mod.start(req, caps, self.settings, jid)
            self.jobs.add(job)
            self.report(caps, jid, task, spend_token, job)
            job.start()
            return self.campaign_envelope(job, None)
        if mod.KIND == "brief":
            caps = self.caps(handler)
            jid = self.jobs.new_id()
            caps.bind_job(jid)
            job = mod.start(req, caps, self.settings, jid)  # validates: a 400 before a 409
            self.brief_conflict(task, inp, scope, doc)
            self.jobs.add(job)
            self.report(caps, jid, task, spend_token, job)
            job.start()
            # a long task's first reply is queued, with no change (§2 Jobs): the
            # host polls, and every poll carries what finished since
            first = {**job.view(), "state": "queued", "progress": {"done": 0, "total": len(job.stages)},
                     "stage": job.stages[0], "finished_at": None, "error": None}
            return self.envelope(job.task, job.handler, first, {**job.result(), "summary": "queued"}, None, job.caps)
        if mod.KIND == "deck":
            caps = self.caps(handler)
            jid = self.jobs.new_id()
            caps.bind_job(jid)
            job = mod.start(req, caps, self.settings, jid)  # validates: a 400 or 503 before a 409
            running = self.jobs.unfinished(scope, doc, ("build_deck",))
            if running:   # error.job_id: the running job, so a page that lost it (a new tab, a reload) attaches with job_status
                raise TaskError(409, "job_state", "a build_deck job on this document is still running; one segment of a run at a time",
                                {"job_id": running[0].id})
            self.jobs.add(job)
            self.report(caps, jid, task, spend_token, job)
            job.start()
            first = {**job.view(), "state": "queued", "progress": {"done": 0, "total": 1}, "stage": "build", "finished_at": None, "error": None}
            return self.envelope(job.task, job.handler, first, {**job.result(), "summary": "queued"}, None, job.caps)
        if mod.KIND == "territories":
            # Ideation (§13a): a step of a board, in this process. A model step is a job thread; a quick move is finished when it replies.
            caps = self.caps(handler)
            jid = self.jobs.new_id()
            caps.bind_job(jid)
            job = mod.start(req, caps, self.settings, jid)  # validates: a 400 or 503 before a 409
            running = self.jobs.unfinished(scope, doc, ("run_ideation",))
            if running and getattr(job, "move", None) is not None:
                # a person's choice about a world while a step runs: it waits inside that step and is applied to the document the step returns
                from .doc import ctx_data
                _, ref = job.move(ctx_data(clan))          # a move the document refuses is refused now, in words, not lost later
                if ref:
                    first = {**job.view(), "state": "failed", "finished_at": iso(), "error": {"type": "refused", "message": " ".join(ref)}}
                    return self.envelope(job.task, job.handler, first, {"summary": "Failed: " + " ".join(ref), "step": job.step}, None, job.caps)
                if running[0].defer(job.move):
                    first = {**job.view(), "state": "done", "progress": {"done": 1, "total": 1}, "finished_at": iso(), "error": None}
                    return self.envelope(job.task, job.handler, first, {"summary": "Saved. It is kept with the step that is running.", "step": job.step}, None, job.caps)
            elif running:
                raise TaskError(409, "job_state", f"a {task} step on this document is still running; one step at a time")
            self.jobs.add(job)
            self.report(caps, jid, task, spend_token, job)
            job.start()
            return self.brief_envelope(job, job.reply_change(clan))
        if mod.KIND == "deck_sync":
            # sync_deck (deck-simple-page): a build_deck job of this document still running here is the truth, and its reply is the
            # answer (the page follows it, as after a 409 job_state); else the engine is read once and its state written back.
            running = self.jobs.unfinished(scope, doc, ("build_deck",))
            if running:
                return self.brief_envelope(running[0], running[0].reply_change(clan))
            caps = self.caps(handler)
            jid = self.jobs.new_id()
            t0 = iso()
            result, change = mod.run(req, caps, self.settings, jid)
            job = {"id": jid, "state": "done", "progress": {"done": 1, "total": 1}, "started_at": t0, "finished_at": iso(), "error": None}
            return self.envelope(task, handler, job, result, change, caps)
        if mod.KIND in ("deck_file", "territories_file"):   # attach_production: hand the deck engine the person's Production file; no change to the document
            caps = self.caps(handler)
            jid = self.jobs.new_id()
            t0 = iso()
            result = mod.run(req, self.settings)
            job = {"id": jid, "state": "done", "progress": {"done": 1, "total": 1}, "started_at": t0, "finished_at": iso(), "error": None}
            return self.envelope(task, handler, job, result, None, caps)
        if mod.KIND == "short":
            if task == "compose_report" and self.jobs.unfinished_campaign(scope, doc):
                raise TaskError(409, "job_state", "a start_campaign job on this document is unfinished; one "
                                                  "composition of a document at a time")
            caps = self.caps(handler)
            jid = self.jobs.new_id()
            caps.bind_job(jid)
            t0 = iso()
            self.report(caps, jid, task, spend_token)
            try:
                if task == "compose_report":
                    result, change, hits = mod.run(req, caps, jid)
                else:
                    result, change, hits = mod.run(req, caps)
            finally:   # whatever it spent counts, a refusal or a failure too
                if self.spend is not None and spend_token:
                    self.spend.finish(jid)
            job = {"id": jid, "state": "done", "progress": {"done": 1, "total": 1}, "started_at": t0,
                   "finished_at": iso(), "error": None}
            if task == "compose_report":
                job.update(stage="report", question=None)
            return self.envelope(task, handler, job, result, change, caps, hits)
        # long
        caps = self.caps(handler)
        jid = self.jobs.new_id()
        caps.bind_job(jid)
        total, work = mod.prepare(req, caps, self.settings)  # validates: a 400 before a 409
        if task == "reconsider" and self.jobs.unfinished(scope, doc, ("reconsider",)):
            # one at a time per document: two would write the same parts of it over each other
            raise TaskError(409, "job_state", "a reconsider job on this document is still running; send these "
                                              "reviews with the next one")
        if task == "brand_build" and self.jobs.unfinished(scope, doc, ("brand_build",)):
            raise TaskError(409, "job_state", "a brand_build job on this document is still running; one file at a time")
        job = LongJob(jid, task, handler, doc, scope, caps, total, work)
        self.jobs.add(job)
        self.report(caps, jid, task, spend_token, job)
        job.start()
        return self.envelope(task, handler, {**job.view(), "state": "queued", "progress": {"done": 0, "total": total}},
                             {"summary": f"queued: {total} run(s)"}, None, caps)


def _long_summary(job) -> str:
    v = job.view()
    if job.state == "failed":
        return f"failed: {job.error['message']}"
    if job.state == "cancelled":
        return "cancelled: nothing it was doing was saved"
    return f"{v['progress']['done']} of {v['progress']['total']} run(s) done"


def _has_scope(obj) -> bool:
    return isinstance(obj, dict) and any(k in obj for k in ("scope", "tenant", "org", "org_id", "tenant_id"))


def create_app(settings: Settings | None = None, **components) -> FastAPI:
    settings = settings or Settings.from_env()
    mw = Middleware(settings, **components)

    @contextlib.asynccontextmanager
    async def lifespan(_app):
        yield
        mw.shutdown()
        if mw.spend is not None:
            mw.spend.stop()

    app = FastAPI(title="napkin-middleware", docs_url=None, redoc_url=None, openapi_url=None, lifespan=lifespan)
    app.state.mw = mw

    def err(status, etype, message, extra=None):
        return JSONResponse({"error": {**(extra or {}), "type": etype, "message": message}}, status_code=status)

    @app.get("/healthz")
    def healthz():
        return {"ok": True, "api": API, "backend": backend(), "model": mw.model_port.model,
                "model_api": mw.model_port.api, "model_routes": mw.model_port.routes.table(), "research": bool(mw.research_port),
                "retrieval": bool(mw.retrieval_port), "stages": STAGES}

    @app.post("/v1/tasks")
    async def tasks(request: Request):
        if settings.token:
            auth = request.headers.get("authorization", "")
            given = auth[7:] if auth.lower().startswith("bearer ") else request.headers.get("x-api-key", "")
            if given != settings.token:
                return err(401, "unauthenticated", "missing or wrong credentials")
        raw = await request.body()
        if not raw or len(raw) > MAX_BODY:
            return err(400, "invalid_input", "empty or oversized body")
        try:
            body = json.loads(raw)
        except (json.JSONDecodeError, UnicodeDecodeError):
            return err(400, "invalid_input", "the body is not JSON")
        except RecursionError:
            return err(400, "invalid_input", "the body is nested too deeply to read")
        # A lone surrogate ("\ud800" with no pair) parses, then fails wherever the text is next encoded:
        # refused here, in words. Only a body that writes such an escape is checked.
        if b"\\ud" in raw.lower():
            try:
                json.dumps(body, ensure_ascii=False).encode("utf-8")
            except UnicodeEncodeError:
                return err(400, "invalid_input", "the body holds text that is not valid Unicode (half of a "
                                                 "surrogate pair)")
        payload = body.get("payload") if isinstance(body, dict) else None
        task = payload.get("task", "?") if isinstance(payload, dict) else "?"  # what is wrong with it: mw.handle
        try:
            import anyio
            out = await anyio.to_thread.run_sync(mw.handle, body, request.headers.get("x-napkin-scope") or None)
        except TaskError as e:
            log.info("%s %s %s", e.status, task, e.etype)
            return err(e.status, e.etype, e.message, getattr(e, "extra", None))
        except RecursionError:  # a body that parsed, too deep to walk; logged whole, in case it is ours instead
            log.warning("400 %s invalid_input (nested too deeply)", task, exc_info=True)
            return err(400, "invalid_input", "the body is nested too deeply to read")
        except Exception as e:
            log.error("500 %s %s: %s", task, type(e).__name__, e, exc_info=True)
            return err(500, "internal", "the middleware failed to handle this task")
        log.info("200 %s %s job=%s", task, out["handler"], out["job"]["state"])
        return JSONResponse(out)

    @app.exception_handler(404)
    async def not_found(request, exc):
        return err(404, "not_found", "no such route")

    return app


def log_thread_errors():
    """An exception that escapes any thread (a job's, a stage's, a pool's) is logged with its traceback
    through logging, so it reaches CloudWatch in the same format as everything else."""
    def hook(args):
        if args.exc_type is SystemExit:
            return
        name = args.thread.name if args.thread is not None else "?"
        log.error("uncaught %s in thread %s: %s", args.exc_type.__name__, name, args.exc_value,
                  exc_info=(args.exc_type, args.exc_value, args.exc_traceback))
    threading.excepthook = hook


def main():
    import uvicorn
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(name)s %(levelname)s %(message)s")
    log_thread_errors()
    settings = Settings.from_env()
    metrics.enable_by_default()
    if settings.port in (8080, 8090, 8790, 8791, 8792, 8796):
        raise SystemExit(f"refusing to bind port {settings.port}")
    app = create_app(settings)
    log.info("%s on http://%s:%d/v1/tasks scope=%s model=%s/%s research=%s retrieval=%s layers=%s", API,
             settings.host, settings.port, settings.scope, settings.model_api, settings.model,
             settings.research_url or "none", settings.retrieval_url or "none",
             settings.layers_url or ("postgres (in process)" if settings.layers_dsn else "none"))
    uvicorn.run(app, host=settings.host, port=settings.port, log_level="warning")


if __name__ == "__main__":
    main()
