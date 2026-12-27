# AI contribution: Below 50% AI-generated
"""Controller interface: what a strategy receives and what it may return.

Implements US-2.1, Task 2.1.1 (#37). Design pattern: Strategy, with every
holding rule implementing ``DecisionController``; the snapshot types are
frozen Value Objects. Strategies are read-only (Mathematical Foundations), so
a strategy gets a snapshot it cannot change and returns ``HoldAction``
requests that the rule checking layer (US-2.5) may shorten or refuse.
Times are in seconds of simulation clock.
"""

import math
from abc import ABC, abstractmethod
from dataclasses import dataclass
from typing import ClassVar

from simulator.control.planning import FutureVisit
from simulator.control.validation import finite_number
from simulator.trains.suspension import LineSuspension


def _check_text(label: str, value: object) -> None:
    if not isinstance(value, str) or not value.strip():
        raise ValueError(f"{label} must be a non-empty string")


@dataclass(frozen=True, slots=True)
class HoldAction:
    """A request to hold ``train_id`` at its platform for ``duration_s`` > 0.

    ``reason`` is copied to the ``Hold`` event. A strategy that does not want
    to hold returns no action. Raises ``ValueError`` naming a bad field.
    """

    train_id: str
    duration_s: float
    reason: str

    def __post_init__(self) -> None:
        _check_text("HoldAction.train_id", self.train_id)
        _check_text("HoldAction.reason", self.reason)
        # bool is a subclass of int, so it is excluded explicitly
        duration = self.duration_s
        if isinstance(duration, bool) or not isinstance(duration, int | float):
            raise ValueError("HoldAction.duration_s must be a number of seconds")
        if not math.isfinite(duration) or duration <= 0:
            raise ValueError(
                f"HoldAction.duration_s must be finite and > 0, got {duration}"
            )


def as_actions(hold: HoldAction | None) -> tuple[HoldAction, ...]:
    """Return ``hold`` as the action tuple that ``evaluate`` gives back.

    ``None`` means the strategy does not want to hold, which gives ``()``.
    Every strategy returns through this helper, so all of them return the
    same kind of value whether or not they hold.
    """
    holds = [] if hold is None else [hold]
    return tuple(holds)


@dataclass(frozen=True, slots=True)
class TrainState:
    """One train as a strategy sees it; times may carry prediction error (#39).

    The next-stop fields are ``None`` when the train has no further stop.
    """

    train_id: str
    line_id: str
    next_platform_id: str | None
    predicted_arrival_s: float | None
    scheduled_departure_s: float | None
    delay_s: float
    onboard_load: int
    capacity: int


@dataclass(frozen=True, slots=True)
class CurrentVisitState:
    """Value Object for the current stop's line and origin flag (#206, US-2.4).

    ``TrainState`` describes the next stop; this describes the occupied stop.
    Gap, suspensions and past departures use the snapshot's existing fields.
    All times are in seconds (Mathematical Foundations section 6).
    """

    line_id: str
    is_trip_origin: bool


@dataclass(frozen=True, slots=True)
class PlatformState:
    """Waiting passengers; ``last_departure_s`` is ``None`` before the first."""

    platform_id: str
    waiting_count: int
    last_departure_s: float | None


@dataclass(frozen=True, slots=True)
class IncomingTransfer:
    """A transfer group from one train arrival, still walking (pulsed arrivals).

    ``passenger_count`` is how many are still walking; ``group_size`` is the
    whole group released at ``feeder_arrival_s``. The break-even rule (#41)
    needs both the original size M and the time since the feeder arrived.
    ``feeder_system_delayed`` is whether the feeder was late from a hold when
    it arrived; the one-hop rule (#53, #399) won't hold another train for it.
    """

    group_id: str
    platform_id: str
    passenger_count: int
    first_arrival_s: float
    last_arrival_s: float
    feeder_arrival_s: float
    group_size: int
    feeder_system_delayed: bool = False


@dataclass(frozen=True, slots=True)
class ObservationSnapshot:
    """Everything a strategy sees when ``train_id`` is ready to leave.

    ``scheduled_departure_s`` is this stop's timetable departure in seconds,
    including at a final stop. ``TrainState`` describes each train's next stop.
    ``service_irregularity`` is the deciding service's rolling normalized
    headway deviation, or ``None`` until a valid gap has been measured.
    ``current_visit`` gives the current stop's line and origin flag, or ``None``
    for older sources and planning observations of other visits.
    ``clearance_buffer_s`` is how long a platform stays empty after a train
    leaves before the next may enter (#366), so planners project entries the
    way the engine allows them.
    Raises ``ValueError`` if a collection is not a tuple.
    """

    time_s: float
    train_id: str
    station_id: str
    platform_id: str
    scheduled_departure_s: float
    trains: tuple[TrainState, ...]
    platforms: tuple[PlatformState, ...]
    incoming_transfers: tuple[IncomingTransfer, ...]
    service_irregularity: float | None = None
    future_visits: tuple[FutureVisit, ...] = ()
    minimum_gap_s: float = 90.0
    suspensions: tuple[LineSuspension, ...] = ()
    headway_visits: tuple[FutureVisit, ...] = ()
    current_visit: CurrentVisitState | None = None
    clearance_buffer_s: float = 0.0

    def __post_init__(self) -> None:
        # Frozen only stops reassignment; a list or deque could still be changed
        # in place, so every collection must be an immutable tuple
        for name in (
            "trains",
            "platforms",
            "incoming_transfers",
            "future_visits",
            "suspensions",
            "headway_visits",
        ):
            if not isinstance(getattr(self, name), tuple):
                raise ValueError(f"ObservationSnapshot.{name} must be a tuple")
        gap = finite_number("ObservationSnapshot.minimum_gap_s", self.minimum_gap_s)
        if gap <= 0:
            raise ValueError("ObservationSnapshot.minimum_gap_s must be > 0")
        finite_number(
            "ObservationSnapshot.clearance_buffer_s", self.clearance_buffer_s, 0.0
        )


class DecisionController(ABC):
    """Interface every control strategy implements.

    ``name`` selects the strategy in a scenario.
    """

    name: ClassVar[str]

    @abstractmethod
    def evaluate(self, observation: ObservationSnapshot) -> tuple[HoldAction, ...]:
        """Return the holds requested at this decision point, possibly none."""
