# AI contribution: 50% or more AI-generated
"""Tests for the simulation limits: rate limit, run slots and time limit.

The limiter and slot tests use a hand-advanced clock, so every window edge is
an exact number. The route tests use real apps with small limits and an
unknown connection, which passes the limits and then returns a quick 404, so
no simulation has to run except in the time limit test.
"""

import tempfile
import threading
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

from api.main import create_app
from api.run_limits import (
    MAX_TRACKED_CLIENTS,
    RateLimitedError,
    RunLimits,
    RunTimeoutError,
    ServerBusyError,
    SimulatedHoursError,
    SlidingWindowLimiter,
    check_simulated_hours,
)
from api.settings import LIMIT_VARIABLES, Settings

UNKNOWN = {"connection_id": "nowhere-rem-grey"}
ROUTE_BODIES = {
    "/simulation/run": UNKNOWN,
    "/simulation/comparison": UNKNOWN,
    "/simulation/passenger-comparison": UNKNOWN,
    "/simulation/replication-comparison": {**UNKNOWN, "replications": 2},
    "/simulation/paired-comparison": {**UNKNOWN, "replications": 2},
}


class FakeClock:
    """A monotonic clock the test moves by hand."""

    def __init__(self) -> None:
        self.now = 0.0

    def __call__(self) -> float:
        return self.now


def _limits(clock: FakeClock, **overrides: float) -> RunLimits:
    values = {"max_concurrent_runs": 2, "requests_per_minute": 30, "timeout_s": 10.0}
    return RunLimits(**{**values, **overrides}, clock=clock)


# Simulated hours


@pytest.mark.parametrize(
    ("replications", "run_duration_s"),
    [
        (50, 3600),  # 2 x 50 x 1 h = 100 h, exactly the cap
        (2, 73800),  # 2 x 2 x 20.5 h = 82 h
    ],
)
def test_simulated_hours_up_to_the_cap_are_allowed(replications, run_duration_s):
    check_simulated_hours(replications, run_duration_s)


@pytest.mark.parametrize(
    ("replications", "run_duration_s", "hours"),
    [
        (3, 73800, "123"),  # 2 x 3 x 20.5 h, a full day
        (50, 3601, "100.028"),  # one second past the cap's one-hour runs
    ],
)
def test_simulated_hours_over_the_cap_are_refused(replications, run_duration_s, hours):
    with pytest.raises(SimulatedHoursError, match=f"simulate {hours} hours"):
        check_simulated_hours(replications, run_duration_s)


# Rate limit


def test_limiter_refuses_the_request_over_the_limit_with_the_wait_in_seconds():
    clock = FakeClock()
    limiter = SlidingWindowLimiter(3, clock=clock)
    for moment in (0.0, 10.0, 20.0):
        clock.now = moment
        limiter.acquire("a")
    clock.now = 30.0
    with pytest.raises(RateLimitedError) as refused:
        limiter.acquire("a")
    # The request at 0 s leaves the 60 s window at 60 s, 30 s from now
    assert refused.value.retry_after_s == 30
    assert refused.value.limit == 3


def test_limiter_admits_again_exactly_when_the_oldest_request_leaves_the_window():
    """Boundary: refused at 59.5 s (wait rounded up to 1 s), admitted at 60 s."""
    clock = FakeClock()
    limiter = SlidingWindowLimiter(1, clock=clock)
    limiter.acquire("a")
    clock.now = 59.5
    with pytest.raises(RateLimitedError) as refused:
        limiter.acquire("a")
    assert refused.value.retry_after_s == 1
    clock.now = 60.0
    limiter.acquire("a")


def test_refused_requests_do_not_push_back_the_next_admission():
    clock = FakeClock()
    limiter = SlidingWindowLimiter(1, clock=clock)
    limiter.acquire("a")
    for moment in (20.0, 40.0, 59.0):
        clock.now = moment
        with pytest.raises(RateLimitedError):
            limiter.acquire("a")
    clock.now = 60.0
    limiter.acquire("a")


def test_each_client_has_its_own_limit():
    clock = FakeClock()
    limiter = SlidingWindowLimiter(1, clock=clock)
    limiter.acquire("a")
    limiter.acquire("b")
    with pytest.raises(RateLimitedError):
        limiter.acquire("a")


def test_limiter_forgets_idle_clients_once_many_are_tracked():
    """Edge case: requests from many addresses cannot grow memory forever."""
    clock = FakeClock()
    limiter = SlidingWindowLimiter(5, clock=clock)
    for client in range(MAX_TRACKED_CLIENTS - 1):
        limiter.acquire(f"idle-{client}")
    clock.now = 30.0
    limiter.acquire("active")
    clock.now = 61.0
    limiter.acquire("new")
    # The idle clients' requests left the window at 60 s; "active" is kept
    assert set(limiter._starts) == {"active", "new"}


# Run slots


def test_guard_refuses_a_request_when_every_slot_is_taken():
    limits = _limits(FakeClock(), max_concurrent_runs=2)
    with (
        limits.guard("a"),
        limits.guard("b"),
        pytest.raises(ServerBusyError),
        limits.guard("c"),
    ):
        pass
    # Both slots are free again after the requests finish
    with limits.guard("c"), limits.guard("d"):
        pass


def test_guard_frees_the_slot_when_the_request_fails():
    limits = _limits(FakeClock(), max_concurrent_runs=1)
    with pytest.raises(OSError), limits.guard("a"):
        raise OSError("disk full")
    with limits.guard("a"):
        pass


def test_requests_on_two_threads_share_the_slots():
    """Only one of two simultaneous requests gets the single slot."""
    limits = _limits(FakeClock(), max_concurrent_runs=1)
    inside = threading.Event()
    release = threading.Event()

    def hold_the_slot() -> None:
        with limits.guard("a"):
            inside.set()
            release.wait(timeout=5)

    holder = threading.Thread(target=hold_the_slot)
    holder.start()
    assert inside.wait(timeout=5)
    try:
        with pytest.raises(ServerBusyError), limits.guard("b"):
            pass
    finally:
        release.set()
        holder.join(timeout=5)
    with limits.guard("b"):
        pass


def test_background_work_waits_for_a_shared_run_slot():
    limits = _limits(FakeClock(), max_concurrent_runs=1)
    inside = threading.Event()
    release = threading.Event()
    background_started = threading.Event()

    def hold_request() -> None:
        with limits.guard("a"):
            inside.set()
            release.wait(timeout=5)

    def run_background() -> None:
        with limits.background_guard():
            background_started.set()

    holder = threading.Thread(target=hold_request)
    background = threading.Thread(target=run_background)

    holder.start()
    assert inside.wait(timeout=5)

    background.start()
    try:
        assert not background_started.wait(timeout=0.1)
    finally:
        release.set()
        holder.join(timeout=5)
        background.join(timeout=5)

    assert background_started.is_set()
    assert not holder.is_alive()
    assert not background.is_alive()


def test_background_work_has_deadline_without_using_client_rate_limit():
    clock = FakeClock()
    limits = _limits(clock, requests_per_minute=1, timeout_s=10.0)

    with limits.background_guard():
        clock.now = 10.001
        with pytest.raises(RunTimeoutError):
            limits.check_deadline()

    # The background deadline is cleared when the work finishes.
    limits.check_deadline()

    # Background work did not consume the client's one allowed request.
    with limits.guard("a"):
        pass

    with pytest.raises(RateLimitedError), limits.guard("a"):
        pass


# Time limit


def test_check_deadline_stops_a_request_only_after_its_time_limit():
    clock = FakeClock()
    limits = _limits(clock, timeout_s=10.0)
    with limits.guard("a"):
        clock.now = 10.0
        limits.check_deadline()  # exactly at the limit is still allowed
        clock.now = 10.001
        with pytest.raises(RunTimeoutError, match="longer than 10 s"):
            limits.check_deadline()


def test_check_deadline_does_nothing_outside_a_request():
    """Scripts and tests that call the run service directly are never stopped."""
    clock = FakeClock()
    limits = _limits(clock, timeout_s=10.0)
    with limits.guard("a"):
        pass
    clock.now = 1_000.0
    limits.check_deadline()


def test_each_request_gets_its_own_deadline():
    clock = FakeClock()
    limits = _limits(clock, timeout_s=10.0)
    with limits.guard("a"):
        clock.now = 8.0
    with limits.guard("a"):
        clock.now = 16.0  # 8 s into the second request
        limits.check_deadline()


# Routes


def test_rate_limited_route_returns_429_with_retry_after_readable_by_the_web_app():
    client = TestClient(create_app(Settings(run_requests_per_minute=1)))
    origin = {"Origin": "http://localhost:5173"}
    first = client.post("/simulation/run", json=UNKNOWN, headers=origin)
    assert first.status_code == 404
    refused = client.post("/simulation/run", json=UNKNOWN, headers=origin)
    assert refused.status_code == 429
    assert 1 <= int(refused.headers["retry-after"]) <= 60
    assert "retry-after" in refused.headers["access-control-expose-headers"].lower()
    assert refused.json()["detail"].startswith(
        "Too many simulation requests (limit 1 per minute)"
    )


@pytest.mark.parametrize("path", ROUTE_BODIES)
def test_every_simulation_route_is_rate_limited(path):
    client = TestClient(create_app(Settings(run_requests_per_minute=1)))
    assert client.post(path, json=ROUTE_BODIES[path]).status_code == 404
    assert client.post(path, json=ROUTE_BODIES[path]).status_code == 429


def test_invalid_settings_and_reads_do_not_count_toward_the_rate_limit():
    """A 422 is refused before the limit, and reading results is never limited."""
    client = TestClient(create_app(Settings(run_requests_per_minute=1)))
    assert client.post("/simulation/run", json={}).status_code == 422
    assert client.post("/simulation/run", json=UNKNOWN).status_code == 404
    assert client.get(f"/simulation/runs/{'0' * 64}/results").status_code == 404


def test_route_returns_503_while_every_slot_is_taken():
    app = create_app(Settings(max_concurrent_runs=1))
    client = TestClient(app)
    with app.state.run_limits.guard("another user"):
        busy = client.post("/simulation/run", json=UNKNOWN)
    assert busy.status_code == 503
    assert busy.json()["detail"] == (
        "The simulator is busy with other runs. Try again in a moment."
    )
    assert client.post("/simulation/run", json=UNKNOWN).status_code == 404


def test_run_over_the_time_limit_returns_504_and_leaves_nothing_behind():
    """A real run with a 1 ms limit: stopped, not cached, temporary folder removed."""
    app = create_app(Settings(run_timeout_s=0.001))
    client = TestClient(app)
    temp_root = Path(tempfile.gettempdir())
    before = set(temp_root.glob("transitsync-api-run-*"))
    body = {"connection_id": "edouard_montpetit-rem-blue"}

    stopped = client.post("/simulation/run", json=body)

    assert stopped.status_code == 504
    assert stopped.json()["detail"] == (
        "The simulation took longer than 0.001 s and was stopped."
    )
    assert set(temp_root.glob("transitsync-api-run-*")) == before
    # The same settings run again instead of waiting on the stopped run
    assert client.post("/simulation/run", json=body).status_code == 504


# Settings


def test_limits_default_when_the_environment_sets_none(monkeypatch):
    for variable in LIMIT_VARIABLES.values():
        monkeypatch.delenv(variable, raising=False)
    settings = Settings.from_environment()
    assert settings.max_concurrent_runs == 4
    assert settings.run_requests_per_minute == 30
    assert settings.run_timeout_s == Settings.model_fields["run_timeout_s"].default


def test_limits_are_read_from_the_environment(monkeypatch):
    monkeypatch.setenv("TRANSITSYNC_MAX_CONCURRENT_RUNS", "2")
    monkeypatch.setenv("TRANSITSYNC_RUN_REQUESTS_PER_MINUTE", " 10 ")
    monkeypatch.setenv("TRANSITSYNC_RUN_TIMEOUT_S", "45.5")
    settings = Settings.from_environment()
    assert settings.max_concurrent_runs == 2
    assert settings.run_requests_per_minute == 10
    assert settings.run_timeout_s == 45.5
    limits = create_app(settings).state.run_limits
    assert (limits.requests_per_minute, limits.timeout_s) == (10, 45.5)


@pytest.mark.parametrize(
    ("variable", "value"),
    [
        ("TRANSITSYNC_MAX_CONCURRENT_RUNS", "0"),
        ("TRANSITSYNC_MAX_CONCURRENT_RUNS", "two"),
        ("TRANSITSYNC_RUN_REQUESTS_PER_MINUTE", "1.5"),
        ("TRANSITSYNC_RUN_REQUESTS_PER_MINUTE", ""),
        ("TRANSITSYNC_RUN_TIMEOUT_S", "0"),
        ("TRANSITSYNC_RUN_TIMEOUT_S", "inf"),
    ],
)
def test_invalid_limits_stop_the_api_at_startup(monkeypatch, variable, value):
    monkeypatch.setenv(variable, value)
    with pytest.raises(ValidationError):
        create_app()
