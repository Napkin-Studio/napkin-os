"""Spend reporting: tells napkin-web what each job cost, so it can keep an agency's monthly AI spend and refuse new
jobs at a cap (features/spend-caps.clan, approach A).

napkin-web signs who a request is for into an opaque `X-Napkin-Scope` header on every submit. The middleware never
reads it: it keeps the token with the job and hands it back here, beside the job's running cost:

    POST {NAPKIN_USAGE_URL}/api/internal/usage
    Authorization: Bearer {NAPKIN_USAGE_KEY}
    {"jobs": [{"scope": "<token>", "job": "<job id>", "task": "build_deck", "usd": 1.23, "started": 1765350000}]}

`usd` is the job's running total so far, never an increment: napkin-web keeps each job's highest figure, so sending a
figure twice, late or out of order is harmless. At most 1000 jobs go in one post.

When it sends: every REPORT_EVERY seconds for every scoped job that is running or has finished and is not yet
confirmed, and at once when a job ends (`finish`: a short task at its return, a long job at its end, failed and
cancelled too, since whatever it spent counts). A job is dropped after napkin-web confirms its final figure.
A job that has spent nothing is not reported (there is nothing to count).

It never touches a job: a failed post is a warning and is tried again at the next tick; the queue is bounded; the HTTP
call has a short timeout; a job without a scope is never tracked. Off unless NAPKIN_USAGE_URL and NAPKIN_USAGE_KEY are set.
"""

from __future__ import annotations

import logging
import threading
import time

import httpx

log = logging.getLogger("napkin.spend")

REPORT_EVERY = 60.0     # seconds between ticks
HTTP_TIMEOUT = 5.0      # seconds for one post
SHUTDOWN_TIMEOUT = 3.0  # seconds for the last post when the middleware stops
MAX_JOBS_PER_POST = 1000
MAX_TRACKED = 2000      # jobs held at once; past it the oldest finished is dropped, with an error in the log
TERMINAL = ("done", "failed", "cancelled")


def job_cost(caps) -> float:
    """What one job has cost so far, in USD: the sum of

    - its run log's totals (runlog.RunLog.totals, every stage): model calls priced from tokens with engine/prices.json
      (`model_cost`), web searches at the research service's own reported cost (`search_cost`), jev checks (`jev_cost`),
      and pictures paid through the Ideation spend module (`picture_cost`; its Runway lines carry dollars, no tokens);
    - the deck engine's own spend for this job (`caps.engine_usd`), a sidecar's LLM and picture spend that never
      passes through the middleware's model port.

    It leaves out what is not a paid call of the job's: layers and retrieval lookups (our own services), and a call
    whose model has no price in the table (the run log counts it as 0 and says it is unpriced)."""
    rl = getattr(caps, "runlog", None)
    with getattr(rl, "_lock", threading.Lock()):
        tots = list(getattr(rl, "totals", {}).values())
        run = sum(t.get("model_cost", 0.0) + t.get("search_cost", 0.0) + t.get("jev_cost", 0.0)
                  + t.get("picture_cost", 0.0) for t in tots)
    return round(run + float(getattr(caps, "engine_usd", 0.0) or 0.0), 6)


class _Entry:
    """One job being reported. While it runs it holds the job's caps (for the cost) and the job (for its state);
    once it has ended it holds only the final figure."""

    def __init__(self, token: str, job_id: str, task: str, caps, job):
        self.token, self.job_id, self.task = token, job_id, task
        self.started = int(time.time())
        self.caps, self.job = caps, job
        self.final: float | None = None   # set once the job has ended: its last figure
        self.sent: float | None = None    # the highest figure napkin-web has confirmed

    def over(self) -> bool:
        return self.final is not None

    def freeze(self):
        """The job has ended: take its figure and let go of the job."""
        if self.final is None:
            self.final = job_cost(self.caps)
            self.caps = self.job = None

    def usd(self) -> float:
        return self.final if self.final is not None else job_cost(self.caps)

    def check_state(self):
        if self.final is None and getattr(self.job, "state", None) in TERMINAL:
            self.freeze()


class SpendReporter:
    def __init__(self, url: str, key: str, every: float = REPORT_EVERY, timeout: float = HTTP_TIMEOUT, client=None):
        self.url = url.rstrip("/") + "/api/internal/usage"
        self._key, self.every, self.timeout = key, every, timeout
        self._client = client
        self._lock = threading.Lock()        # the queue
        self._flush_lock = threading.Lock()  # one post at a time
        self._jobs: dict[str, _Entry] = {}
        self._wake = threading.Event()
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None

    # -- what the middleware calls (none of it blocks or raises into a job) ------------------------------------------
    def start(self):
        self._thread = threading.Thread(target=self._loop, name="spend-report", daemon=True)
        self._thread.start()

    def track(self, token: str | None, job_id: str, task: str, caps, job=None):
        """A job that spends has begun. No token (the request had no X-Napkin-Scope): never reported."""
        if not token:
            return
        try:
            with self._lock:
                self._jobs[job_id] = _Entry(token, job_id, task, caps, job)
                if len(self._jobs) > MAX_TRACKED:
                    self._shed()
        except Exception:  # noqa: BLE001 - reporting never stops a job
            log.exception("spend: could not track job %s", job_id)

    def finish(self, job_id: str):
        """The job has ended: its final figure is posted at once."""
        try:
            with self._lock:
                e = self._jobs.get(job_id)
                if e is not None:
                    e.freeze()
            self._wake.set()
        except Exception:  # noqa: BLE001
            log.exception("spend: could not finish job %s", job_id)

    def stop(self):
        """The middleware is stopping: end the thread, then one last post with a short timeout."""
        self._stop.set()
        self._wake.set()
        if self._thread is not None:
            self._thread.join(self.timeout + 1)
        try:
            self.flush(timeout=SHUTDOWN_TIMEOUT)
        except Exception:  # noqa: BLE001
            log.warning("spend: the last report at shutdown failed", exc_info=True)

    # -- inside ----------------------------------------------------------------------------------------------
    def _shed(self):
        """Over the cap (napkin-web is not answering): drop the oldest finished job, else the oldest."""
        while len(self._jobs) > MAX_TRACKED:
            victim = next((k for k, e in self._jobs.items() if e.over()), None) or next(iter(self._jobs))
            e = self._jobs.pop(victim)
            log.error("spend: %d jobs wait to be reported; dropped %s %s (%s)", MAX_TRACKED, e.task, victim,
                      "finished" if e.over() else "unfinished")

    def _loop(self):
        while not self._stop.is_set():
            self._wake.wait(self.every)
            self._wake.clear()
            if self._stop.is_set():
                return
            try:
                self.flush()
            except Exception:  # noqa: BLE001 - the thread outlives any failure
                log.warning("spend: report failed; trying again at the next tick", exc_info=True)

    def flush(self, timeout: float | None = None):
        """Post what napkin-web has not confirmed. A job that has ended goes with its final figure and is dropped
        once confirmed; one still running goes when its figure has risen since the last confirmed post."""
        with self._flush_lock:
            with self._lock:
                entries = list(self._jobs.values())
            send = []
            for e in entries:
                e.check_state()
                usd = e.usd()
                if usd <= 0 or (e.sent is not None and usd <= e.sent):
                    if e.over():   # nothing to tell, or already told
                        with self._lock:
                            self._jobs.pop(e.job_id, None)
                    continue
                send.append((e, usd))
            for i in range(0, len(send), MAX_JOBS_PER_POST):
                chunk = send[i:i + MAX_JOBS_PER_POST]
                if not self._post(chunk, timeout or self.timeout):
                    return
                with self._lock:
                    for e, usd in chunk:
                        e.sent = usd
                        if e.over():
                            self._jobs.pop(e.job_id, None)

    def _post(self, chunk, timeout) -> bool:
        body = {"jobs": [{"scope": e.token, "job": e.job_id, "task": e.task, "usd": usd, "started": e.started}
                         for e, usd in chunk]}
        try:
            c = self._client or httpx
            r = c.post(self.url, json=body, headers={"Authorization": f"Bearer {self._key}"}, timeout=timeout)
        except Exception as ex:  # noqa: BLE001 - never raised into a job
            log.warning("spend: report of %d job(s) failed (%s); trying again at the next tick", len(chunk), type(ex).__name__)
            return False
        if r.status_code != 200:
            log.warning("spend: napkin-web answered %s to a report of %d job(s)%s; trying again at the next tick",
                        r.status_code, len(chunk), " (the usage key is wrong)" if r.status_code == 401 else "")
            return False
        try:
            out = r.json()
            if out.get("refused"):
                log.info("spend: napkin-web counted %s and refused %s job(s)", out.get("counted"), out.get("refused"))
        except Exception:  # noqa: BLE001 - a 200 is a 200
            pass
        return True
