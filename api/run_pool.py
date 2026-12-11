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
"""

from __future__ import annotations

import time
from collections.abc import Callable
from concurrent.futures import Future, ProcessPoolExecutor
from concurrent.futures import TimeoutError as FutureTimeoutError
from multiprocessing import get_context

from api.run_limits import RunTimeoutError
from api.simulation_run import SimulationRunRequest, SimulationRunService
from api.station_layout import load_station_layouts
from api.station_view import SimulationRunResponse

# A runner takes one request and returns its response; SimulationRunService.run
# calls it for a run that is neither cached nor already in progress.
SideRunner = Callable[[SimulationRunRequest], SimulationRunResponse]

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
    """Build the service a worker reuses for every run it is given."""
    global _worker_service
    _worker_service = SimulationRunService(
        load_station_layouts(), on_event=_check_worker_deadline
    )


def _run_in_worker(
    request: SimulationRunRequest, time_limit_s: float | None
) -> SimulationRunResponse:
    """Run one request without the cache; ``time_limit_s`` of None means no limit.

    The limit starts when the worker picks the run up. Time spent waiting for
    a free worker is covered by the API process's own wait in ``RunPool``.
    """
    global _worker_deadline
    if _worker_service is None:
        raise RuntimeError("run pool worker was not initialized")
    if time_limit_s is not None:
        _worker_deadline = time.monotonic() + time_limit_s
    try:
        return _worker_service.run_without_cache(request)
    finally:
        _worker_deadline = None


class RunPool:
    """A fixed number of worker processes shared by one app's comparisons.

    The size comes from configuration (``TRANSITSYNC_RUN_WORKERS``), never
    from ``os.cpu_count()``, which reports the host's CPUs inside a container
    and ignores a Docker ``cpus`` limit. Processes start on first use.
    """

    def __init__(self, workers: int) -> None:
        if workers < 1:
            raise ValueError("a run pool needs at least one worker")
        self._executor = ProcessPoolExecutor(
            max_workers=workers,
            mp_context=get_context("spawn"),
            initializer=_start_worker,
        )

    def runner(self, time_limit_s: float | None) -> SideRunner:
        """Return a runner that sends each run to a worker and waits for it.

        ``time_limit_s`` is what is left of the request's time limit. The
        worker stops its own run at that point; the wait here also stops at
        that point, so a run still queued behind busy workers is cancelled
        and the request gets the usual timeout instead of waiting on.
        """

        def run_in_pool(request: SimulationRunRequest) -> SimulationRunResponse:
            future: Future[SimulationRunResponse] = self._executor.submit(
                _run_in_worker, request, time_limit_s
            )
            try:
                return future.result(timeout=time_limit_s)
            except FutureTimeoutError as error:
                future.cancel()
                raise RunTimeoutError(
                    "simulation run passed its time limit waiting for a worker"
                ) from error

        return run_in_pool

    def shutdown(self) -> None:
        """Stop the workers; runs already started finish first."""
        self._executor.shutdown(wait=True, cancel_futures=True)
