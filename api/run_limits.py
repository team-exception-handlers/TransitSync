# AI contribution: 50% or more AI-generated
"""Limits on the simulation routes: a per-client rate limit (HTTP 429), a cap
on concurrent runs (503) and a time limit on each request (504).

One simulation request costs seconds of CPU, so these routes are the API's
main availability risk; the Security wiki page explains each limit and its
default. Every ``POST /simulation/...`` route enters ``RunLimits.guard`` once.
The runner calls ``check_deadline`` before every event, so the simulator
itself never reads the clock and seeded runs stay identical.
"""

from __future__ import annotations

import math
import threading
import time
from collections import deque
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from contextvars import ContextVar

from fastapi import Request

WINDOW_S = 60.0
# The Performance wiki page's cap on simulated time per request, counting both
# runs of every replication: 50 one-hour replications use all of it
MAX_SIMULATED_HOURS = 100
# Once this many clients are tracked, clients with no request in the current
# window are forgotten, so requests from many addresses cannot grow memory
# without bound.
MAX_TRACKED_CLIENTS = 1024

# Deadline of the request running in this context, as a reading of the
# RunLimits clock. A context variable rather than an argument, because the
# runner's per-event hook is shared by every request of the app.
_deadline: ContextVar[float | None] = ContextVar("run_deadline", default=None)


class RateLimitedError(Exception):
    """The client started too many simulation requests in the last minute."""

    def __init__(self, limit: int, retry_after_s: int) -> None:
        super().__init__(f"more than {limit} simulation requests per minute")
        self.limit = limit
        self.retry_after_s = retry_after_s


class ServerBusyError(Exception):
    """Every run slot is taken, so the request was refused without waiting."""


class RunTimeoutError(Exception):
    """A simulation request ran past its time limit and was stopped.

    Not a ``RunError`` or ``ValueError``, so the routes' generic 500 handling
    never catches it and it reaches the 504 handler instead.
    """


def client_address(request: Request) -> str:
    """Identify the caller for the rate limit by the address uvicorn reports."""
    return request.client.host if request.client is not None else "unknown"


class SimulatedHoursError(Exception):
    """A replication request would simulate more than the hours cap allows.

    Not a ``ValueError``, so the routes' generic 500 handling never catches
    it; the replication routes answer it with 422.
    """


def check_simulated_hours(replications: int, run_duration_s: float) -> None:
    """Raise SimulatedHoursError if 2R runs of this length pass the cap."""
    hours = 2 * replications * run_duration_s / 3600
    if hours > MAX_SIMULATED_HOURS:
        raise SimulatedHoursError(
            f"{replications} replications simulate {hours:g} hours; "
            f"at most {MAX_SIMULATED_HOURS} are allowed"
        )


class SlidingWindowLimiter:
    """Allow each client at most ``limit`` requests in any ``window_s`` seconds.

    Refused requests are not recorded, so a client that keeps retrying gets
    in again as soon as its oldest accepted request leaves the window.
    """

    def __init__(
        self,
        limit: int,
        window_s: float = WINDOW_S,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self._limit = limit
        self._window_s = window_s
        self._clock = clock
        self._starts: dict[str, deque[float]] = {}
        self._lock = threading.Lock()

    def acquire(self, client: str) -> None:
        """Record one request for ``client``, or raise ``RateLimitedError``."""
        with self._lock:
            now = self._clock()
            if len(self._starts) >= MAX_TRACKED_CLIENTS:
                self._forget_idle_clients(now)
            starts = self._starts.setdefault(client, deque())
            while starts and starts[0] <= now - self._window_s:
                starts.popleft()
            if len(starts) >= self._limit:
                wait_s = starts[0] + self._window_s - now
                raise RateLimitedError(self._limit, max(1, math.ceil(wait_s)))
            starts.append(now)

    def _forget_idle_clients(self, now: float) -> None:
        """Drop clients whose newest request has left the window."""
        cutoff = now - self._window_s
        idle = [
            client
            for client, starts in self._starts.items()
            if not starts or starts[-1] <= cutoff
        ]
        for client in idle:
            del self._starts[client]


class RunLimits:
    """Rate limit, run slots and time limit shared by one app's simulation routes.

    The values are validated once, by ``api.settings.Settings``.
    """

    def __init__(
        self,
        *,
        max_concurrent_runs: int,
        requests_per_minute: int,
        timeout_s: float,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self._limiter = SlidingWindowLimiter(requests_per_minute, clock=clock)
        self._slots = threading.BoundedSemaphore(max_concurrent_runs)
        self._clock = clock
        self.requests_per_minute = requests_per_minute
        self.timeout_s = timeout_s

    @contextmanager
    def guard(self, client: str) -> Iterator[None]:
        """Admit one simulation request from ``client`` and time it.

        Raises ``RateLimitedError`` or ``ServerBusyError`` before any work
        starts. The slot is released and the deadline cleared on exit, even
        when the request fails.
        """
        self._limiter.acquire(client)
        if not self._slots.acquire(blocking=False):
            raise ServerBusyError
        token = _deadline.set(self._clock() + self.timeout_s)
        try:
            yield
        finally:
            _deadline.reset(token)
            self._slots.release()

    @contextmanager
    def background_guard(self) -> Iterator[None]:
        """Run background work using a shared slot and the normal time limit.

        Background work waits for an available slot and does not consume a
        client's request quota.
        """
        self._slots.acquire()
        token = _deadline.set(self._clock() + self.timeout_s)
        try:
            yield
        finally:
            _deadline.reset(token)
            self._slots.release()

    def remaining_s(self) -> float | None:
        """Seconds left before the current request's deadline, at least 0.

        None outside ``guard``. Worker processes cannot read the context
        variable, so the run pool turns this value into a deadline on the
        system-wide monotonic clock and passes that instead (#334).
        """
        deadline = _deadline.get()
        if deadline is None:
            return None
        return max(0.0, deadline - self._clock())

    def check_deadline(self) -> None:
        """Raise ``RunTimeoutError`` once the current request is out of time.

        Does nothing outside ``guard``, so scripts and tests that call the
        run service directly are never stopped.
        """
        deadline = _deadline.get()
        if deadline is not None and self._clock() > deadline:
            raise RunTimeoutError(
                f"simulation request ran longer than {self.timeout_s:g} s"
            )
