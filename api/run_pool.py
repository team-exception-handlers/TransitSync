# AI contribution: 50% or more AI-generated
"""Run single simulations in separate worker processes (#334, R2).

Python's Global Interpreter Lock (GIL) lets only one thread run Python code
at a time, so two simulations started on threads of the API process take
turns. A ``ProcessPoolExecutor`` gives each run its own process and so its
own GIL. Only the uncached run moves to a worker: the results cache and the
list of runs in progress stay in ``SimulationRunService`` in the API process,
so every worker shares one cache.

What crosses to a worker must be picklable (copyable to another process). A
worker receives only the validated ``SimulationRunRequest`` and rebuilds
everything else, including the run's component factory, from its own
``SimulationRunService``. Workers start with ``spawn`` on every platform, so
Windows and the Linux container (where Python 3.14+ defaults to
``forkserver``) start them the same way.

Deadlines cross to a worker as one absolute ``time.monotonic()`` reading, not
as seconds left: that clock is system-wide on Linux (``CLOCK_MONOTONIC``) and
Windows (``QueryPerformanceCounter``), so the API process and its workers read
the same value. Time a run spends waiting for a worker then counts against
its request, and a run whose request already got its 504 stops at once.
"""

from __future__ import annotations

import json
import logging.config
import threading
import time
from collections.abc import Callable
from concurrent.futures import Future, ProcessPoolExecutor
from concurrent.futures import TimeoutError as FutureTimeoutError
from concurrent.futures.process import BrokenProcessPool
from multiprocessing import get_context
from pathlib import Path

from api.run_limits import RunTimeoutError
from api.simulation_run import SimulationRunRequest, SimulationRunService
from api.station_layout import load_station_layouts
from api.station_view import SimulationRunResponse

# A runner takes one request and returns its response; SimulationRunService.run
# calls it for a run that is neither cached nor already in progress.
SideRunner = Callable[[SimulationRunRequest], SimulationRunResponse]

# The same file Uvicorn gets with --log-config (Dockerfile, README). A spawned
# worker starts a fresh Python that never sees that setup, so it loads this
# itself; without it the api and simulator info lines of a comparison's two
# runs were dropped
LOG_CONFIG = Path(__file__).resolve().parents[1] / "config" / "logging.json"

# Each worker process builds one service when it starts and reuses it, so the
# network load and the compiled-kernel warmup happen once per worker, not per
# run. A worker runs one task at a time, so one deadline per process is enough.
_worker_service: SimulationRunService | None = None
_worker_deadline: float | None = None


def _check_worker_deadline() -> None:
    """Stop a worker's run once its request is out of time.

    The API process keeps each request's deadline in a context variable that
    a worker cannot see, so the worker keeps its own copy and the runner
    calls this before every event, as ``RunLimits.check_deadline`` does.
    """
    if _worker_deadline is not None and time.monotonic() > _worker_deadline:
        raise RunTimeoutError("simulation run passed its time limit in a worker")


def _start_worker() -> None:
    """Set up logging, then build the service a worker reuses for every run."""
    global _worker_service
    # Missing only in an unusual install; the worker still runs, just quietly
    if LOG_CONFIG.is_file():
        logging.config.dictConfig(json.loads(LOG_CONFIG.read_text()))
    _worker_service = SimulationRunService(
        load_station_layouts(), on_event=_check_worker_deadline
    )


def _run_in_worker(
    request: SimulationRunRequest, deadline: float | None
) -> SimulationRunResponse:
    """Run one request without the cache; a ``deadline`` of None means no limit.

    ``deadline`` is the request's own deadline as a ``time.monotonic()``
    reading, so it already counts the time the run spent queued. It is
    checked before the run starts: a run picked up after its request timed
    out does no work at all.
    """
    global _worker_deadline
    if _worker_service is None:
        raise RuntimeError("run pool worker was not initialized")
    _worker_deadline = deadline
    try:
        _check_worker_deadline()
        return _worker_service.run_without_cache(request)
    finally:
        _worker_deadline = None


class RunPool:
    """A fixed number of worker processes shared by one app's comparisons.

    The size comes from configuration (``TRANSITSYNC_RUN_WORKERS``), never
    from ``os.cpu_count()``, which reports the host's CPUs inside a container
    and ignores a Docker ``cpus`` limit. Processes start on first use.

    A worker that dies (a crash, or killed for using too much memory) breaks
    a ``ProcessPoolExecutor`` for good, so the pool replaces a broken
    executor with a new one instead of failing every later comparison.
    """

    def __init__(self, workers: int) -> None:
        if workers < 1:
            raise ValueError("a run pool needs at least one worker")
        self._workers = workers
        # Guards swapping the executor: both sides of a comparison can find
        # the same broken executor at once, and only one may replace it
        self._lock = threading.Lock()
        self._executor = self._new_executor()

    def _new_executor(self) -> ProcessPoolExecutor:
        """Build an executor whose workers each start one reusable service."""
        return ProcessPoolExecutor(
            max_workers=self._workers,
            mp_context=get_context("spawn"),
            initializer=_start_worker,
        )

    def _replace_if_broken(self, broken: ProcessPoolExecutor) -> None:
        """Swap ``broken`` for a new executor, unless another thread already has."""
        with self._lock:
            if self._executor is broken:
                self._executor = self._new_executor()
        # Runs still on the broken executor have already failed with it
        broken.shutdown(wait=False, cancel_futures=True)

    def _submit(
        self, request: SimulationRunRequest, deadline: float | None
    ) -> tuple[ProcessPoolExecutor, Future[SimulationRunResponse]]:
        """Queue one run; return the executor it went to and its future.

        A broken executor refuses the run before it starts, so sending it once
        to a new executor cannot run anything twice.
        """
        executor = self._executor
        try:
            return executor, executor.submit(_run_in_worker, request, deadline)
        except BrokenProcessPool:
            self._replace_if_broken(executor)
            executor = self._executor
            return executor, executor.submit(_run_in_worker, request, deadline)

    def runner(self, time_limit_s: float | None) -> SideRunner:
        """Return a runner that sends each run to a worker and waits for it.

        ``time_limit_s`` is what is left of the request's time limit. It is
        turned into one deadline now, so both sides of a comparison share it
        and queue time counts. The worker stops its own run at that deadline;
        the wait here also stops then, so a run still queued behind busy
        workers is cancelled and the request gets the usual timeout.
        """
        deadline = None if time_limit_s is None else time.monotonic() + time_limit_s

        def run_in_pool(request: SimulationRunRequest) -> SimulationRunResponse:
            executor, future = self._submit(request, deadline)
            wait_s = None if deadline is None else max(0.0, deadline - time.monotonic())
            try:
                return future.result(timeout=wait_s)
            except FutureTimeoutError as error:
                future.cancel()
                raise RunTimeoutError(
                    "simulation run passed its time limit waiting for a worker"
                ) from error
            except BrokenProcessPool:
                # The worker died during this run: this request fails, the
                # next one gets a working pool. Not retried, since the same
                # run may be what killed the worker.
                self._replace_if_broken(executor)
                raise

        return run_in_pool

    def shutdown(self) -> None:
        """Stop the workers; runs already started finish first."""
        with self._lock:
            executor = self._executor
        executor.shutdown(wait=True, cancel_futures=True)
