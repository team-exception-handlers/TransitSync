# AI contribution: 50% or more AI-generated
"""Comparisons whose two sides run in worker processes (#334, R2).

The pool uses ``spawn`` on every platform, so these tests run the same way on
Windows and in CI on Linux. Each worker loads the network when it starts, so
tests reuse pooled apps where they can. Apps are used without ``with``: the
lifespan would also start the background sensitivity sweeps, so each test
stops its pool itself.
"""

import os
import time
from collections.abc import Iterator
from concurrent.futures import Future, ThreadPoolExecutor
from concurrent.futures.process import BrokenProcessPool
from contextlib import contextmanager

import pytest
from fastapi.testclient import TestClient

import api.run_pool as run_pool
from api.main import create_app
from api.run_limits import RunLimits, RunTimeoutError
from api.run_pool import RunPool
from api.settings import Settings
from api.simulation_run import SimulationRunRequest

# Same pair as test_simulation_comparison.py: the holding side really holds
SETTINGS = {
    "connection_id": "edouard_montpetit-rem-blue",
    "strategy": "connection_protection",
    "transfer_volume": 84,
}


@contextmanager
def pooled_client(settings: Settings) -> Iterator[TestClient]:
    """Yield a client for an app with workers, and stop the workers after."""
    app = create_app(settings)
    try:
        yield TestClient(app)
    finally:
        app.state.run_pool.shutdown()


def test_pooled_comparison_is_byte_identical_to_an_in_process_one():
    # Reproducibility (US-1.1): where a run happens must not change its output
    in_process = TestClient(create_app(Settings(run_workers=0)))
    expected = in_process.post("/simulation/comparison", json=SETTINGS)
    with pooled_client(Settings(run_workers=2)) as client:
        pooled = client.post("/simulation/comparison", json=SETTINGS)
    assert expected.status_code == pooled.status_code == 200
    assert pooled.content == expected.content


def test_identical_comparisons_at_once_run_each_side_once(monkeypatch):
    # Counted in the API process: the cache and the runs in progress live here
    submitted = []
    real_runner = RunPool.runner

    def counting_runner(pool, time_limit_s):
        run = real_runner(pool, time_limit_s)

        def count_and_run(request):
            submitted.append(request.strategy)
            return run(request)

        return count_and_run

    monkeypatch.setattr(RunPool, "runner", counting_runner)
    settings = {**SETTINGS, "max_hold_time": 120}
    with pooled_client(Settings(run_workers=2)) as client:
        with ThreadPoolExecutor(max_workers=2) as senders:
            sent = [
                senders.submit(client.post, "/simulation/comparison", json=settings)
                for _ in range(2)
            ]
            first, second = (response.result(timeout=120) for response in sent)
        # A third request after both is served from the cache
        third = client.post("/simulation/comparison", json=settings)
    assert first.status_code == second.status_code == third.status_code == 200
    assert first.content == second.content == third.content
    assert sorted(submitted) == ["connection_protection", "no_control"]


def test_comparison_out_of_time_while_waiting_for_a_worker_returns_504():
    # A 1 ms limit is used up before a worker could start, so nothing runs
    with pooled_client(Settings(run_workers=1, run_timeout_s=0.001)) as client:
        stopped = client.post("/simulation/comparison", json=SETTINGS)
        assert stopped.status_code == 504
        # The stopped runs were not cached, so the same request stops again
        again = client.post("/simulation/comparison", json=SETTINGS)
        assert again.status_code == 504


def test_worker_stops_its_own_run_at_the_time_limit(monkeypatch):
    # Calls the worker function in this process, as a worker would after start
    monkeypatch.setattr(run_pool, "_worker_service", None)
    run_pool._start_worker()
    request = SimulationRunRequest.model_validate(SETTINGS)
    deadline = time.monotonic() - 1.0
    with pytest.raises(RunTimeoutError):
        run_pool._run_in_worker(request, deadline)
    # The limit belongs to one run, so the worker's next run starts fresh
    assert run_pool._worker_deadline is None


def test_worker_refuses_to_run_before_it_is_initialized(monkeypatch):
    monkeypatch.setattr(run_pool, "_worker_service", None)
    request = SimulationRunRequest.model_validate(SETTINGS)
    with pytest.raises(RuntimeError, match="not initialized"):
        run_pool._run_in_worker(request, None)


def test_a_pool_needs_at_least_one_worker():
    with pytest.raises(ValueError, match="at least one worker"):
        RunPool(0)


def test_remaining_time_counts_down_inside_guard_only():
    now = [100.0]
    limits = RunLimits(
        max_concurrent_runs=1,
        requests_per_minute=10,
        timeout_s=30.0,
        clock=lambda: now[0],
    )
    assert limits.remaining_s() is None
    with limits.guard("a"):
        now[0] = 112.5
        assert limits.remaining_s() == pytest.approx(17.5)
        now[0] = 200.0
        assert limits.remaining_s() == 0.0
    assert limits.remaining_s() is None


def test_worker_count_comes_from_the_environment(monkeypatch):
    monkeypatch.setenv("TRANSITSYNC_RUN_WORKERS", "3")
    assert Settings.from_environment().run_workers == 3
    monkeypatch.delenv("TRANSITSYNC_RUN_WORKERS")
    assert Settings.from_environment().run_workers == 2


@pytest.mark.parametrize("value", ["-1", "65", "two"])
def test_invalid_worker_count_is_rejected(monkeypatch, value):
    monkeypatch.setenv("TRANSITSYNC_RUN_WORKERS", value)
    with pytest.raises(ValueError, match="run_workers"):
        Settings.from_environment()


class FakeExecutor:
    """Stands in for a ProcessPoolExecutor: records submits, never starts a process.

    ``broken`` makes ``submit`` refuse, as a pool whose worker already died
    does; ``outcome`` is what each future returns or raises.
    """

    def __init__(self, broken=False, outcome=None):
        self.broken = broken
        self.outcome = outcome
        self.submitted = []
        self.shut_down = False

    def submit(self, function, *args):
        if self.broken:
            raise BrokenProcessPool("a worker died")
        self.submitted.append(args)
        future = Future()
        if isinstance(self.outcome, BaseException):
            future.set_exception(self.outcome)
        else:
            future.set_result(self.outcome)
        return future

    def shutdown(self, wait=True, cancel_futures=False):
        self.shut_down = True


def pool_with(monkeypatch, *executors):
    """Build a RunPool whose executors are the given fakes, in order."""
    queue = list(executors)
    monkeypatch.setattr(RunPool, "_new_executor", lambda _pool: queue.pop(0))
    return RunPool(2)


def test_worker_skips_a_run_whose_request_timed_out_in_the_queue(monkeypatch):
    # The run is picked up after its deadline, so the simulator never starts
    started = []

    class Service:
        def run_without_cache(self, request):
            started.append(request)

    monkeypatch.setattr(run_pool, "_worker_service", Service())
    request = object()
    deadline = time.monotonic() - 1.0
    with pytest.raises(RunTimeoutError):
        run_pool._run_in_worker(request, deadline)
    assert started == []
    assert run_pool._worker_deadline is None


def test_both_sides_get_the_same_absolute_deadline(monkeypatch):
    # Queue time counts: a side submitted later still gets the request's deadline
    executor = FakeExecutor(outcome="response")
    pool = pool_with(monkeypatch, executor)
    before = time.monotonic()
    run = pool.runner(30.0)
    after = time.monotonic()
    assert run("holding") == run("no holding") == "response"
    (_, first), (_, second) = executor.submitted
    assert first == second
    assert before + 30.0 <= first <= after + 30.0


def test_no_time_limit_sends_no_deadline(monkeypatch):
    executor = FakeExecutor(outcome="response")
    pool = pool_with(monkeypatch, executor)
    assert pool.runner(None)("request") == "response"
    assert executor.submitted == [("request", None)]


def test_a_pool_broken_before_a_run_is_replaced_and_the_run_goes_ahead(monkeypatch):
    broken, fresh = FakeExecutor(broken=True), FakeExecutor(outcome="response")
    pool = pool_with(monkeypatch, broken, fresh)
    assert pool.runner(None)("request") == "response"
    assert broken.shut_down
    assert fresh.submitted == [("request", None)]


def test_a_worker_dying_during_a_run_fails_that_run_only(monkeypatch):
    dying = FakeExecutor(outcome=BrokenProcessPool("a worker died"))
    fresh = FakeExecutor(outcome="response")
    pool = pool_with(monkeypatch, dying, fresh)
    run = pool.runner(None)
    with pytest.raises(BrokenProcessPool):
        run("first")
    # Not retried (the run may be what killed the worker), but the next is fine
    assert dying.submitted == [("first", None)]
    assert pool.runner(None)("second") == "response"


def test_a_comparison_works_after_a_real_worker_dies():
    # Kills a real spawned worker, as an out-of-memory kill would
    with pooled_client(Settings(run_workers=1)) as client:
        pool = client.app.state.run_pool
        future = pool._executor.submit(os._exit, 1)
        with pytest.raises(BrokenProcessPool):
            future.result(timeout=120)
        response = client.post("/simulation/comparison", json=SETTINGS)
    assert response.status_code == 200
