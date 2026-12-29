# AI contribution: 50% or more AI-generated
"""Prediction error model: what a strategy sees instead of the truth (#39).

Implements US-2.1, Task 2.1.3 and Mathematical Foundations section 7:

    estimate = t_actual + kappa * e,   e ~ Normal(mu(tau), sigma(tau)^2)

tau is the prediction horizon, the seconds until the predicted arrival. The
same form is applied to transfer counts and onboard loads, each with its own
kappa, so the effect of each kind of error can be swept separately.
kappa = 0 is perfect-information mode: errors are still drawn, but every
estimate equals the true value.

Each e is keyed by what it predicts (the decision, the value type and the
train or group), not by draw order, so paired runs with the same seed give the
same prediction the same e even when a hold changes the other snapshots
(section 9, #192).
"""

import math
from collections.abc import Callable
from dataclasses import dataclass, replace
from functools import partial
from typing import Protocol, runtime_checkable

import numpy as np

from simulator.control.interface import (
    IncomingTransfer,
    ObservationSnapshot,
    TrainState,
)
from simulator.control.planning import FutureVisit
from simulator.control.validation import finite_number
from simulator.engine.random_streams import StreamManager

# Published: the Caltrans GTFS-RT "reliable accuracy" band (Master Service
# Agreement, Exhibit H, equation from Swiftly), with error bounds of
# -60 ln(tau_min + 1.3) and +60 ln(tau_min + 1.5) seconds. No archive of
# predicted against actual REM arrivals exists, so the band's half-width
# (offset 1.4, the midpoint) is read as one standard deviation, with mu = 0
# because the band is almost symmetric. Metro has no real-time feed, so the
# same curve is assumed for it (section 7).
ARRIVAL_SIGMA_SCALE_S = 60.0
ARRIVAL_SIGMA_OFFSET_MIN = 1.4
# Assumed: no archive records passenger counts, so a count's error has a
# standard deviation of 10% of the true count (section 7)
COUNT_RELATIVE_SIGMA = 0.10


def _updated[Record](record: Record, **changes: object) -> Record:
    """Copy a frozen dataclass with ``changes``, keeping its own type.

    ``dataclasses.replace`` is typed as returning a generic dataclass, so
    static checkers lose the concrete type (``TrainState``, ``FutureVisit``,
    ...). This wrapper restores it for every copy made in this module.
    """
    return replace(record, **changes)


def arrival_sigma_s(horizon_s: float) -> float:
    """sigma(tau) in seconds; grows with the horizon tau, in seconds.

    A horizon below 0 (a train already due) is treated as 0.
    """
    horizon_min = max(horizon_s, 0.0) / 60.0
    return ARRIVAL_SIGMA_SCALE_S * math.log(horizon_min + ARRIVAL_SIGMA_OFFSET_MIN)


@dataclass(frozen=True, slots=True)
class PredictionErrorSettings:
    """Error multipliers (kappa) for arrival times, transfer counts and loads.

    1 is the published or assumed error level, below 1 better prediction than
    today and 0 perfect information. Raises ``ValueError`` for a negative,
    infinite or non-numeric value.
    """

    arrival_kappa: float = 1.0
    transfer_kappa: float = 1.0
    load_kappa: float = 1.0

    def __post_init__(self) -> None:
        for name in ("arrival_kappa", "transfer_kappa", "load_kappa"):
            value = getattr(self, name)
            checked = finite_number(f"PredictionErrorSettings.{name}", value, 0)
            object.__setattr__(self, name, checked)

    @property
    def perfect_information(self) -> bool:
        """True when every kappa is 0: an unachievable upper bound (section 7)."""
        return not (self.arrival_kappa or self.transfer_kappa or self.load_kappa)

    def to_dict(self) -> dict[str, float]:
        """Return the multipliers as saved in a scenario file and the manifest."""
        return {
            "arrival_kappa": self.arrival_kappa,
            "transfer_kappa": self.transfer_kappa,
            "load_kappa": self.load_kappa,
        }


class PredictionErrorModel:
    """Turns a true snapshot into the estimated one a strategy receives.

    ``draw(*key)`` returns the standard normal e for ``key``; in a run it is
    ``StreamManager.keyed_normal`` on the ``prediction_errors`` stream, so a
    strategy that decides more often never shifts the walking times or group
    sizes.
    """

    def __init__(
        self, settings: PredictionErrorSettings, draw: Callable[..., float]
    ) -> None:
        self.settings = settings
        self._draw = draw
        # Cache only validated rows of the exact same frozen input object.
        # Estimates and draws are always recomputed for each decision.
        self._train_rows: dict[int, tuple[TrainState, tuple[float, ...]]] = {}

    def apply(self, truth: ObservationSnapshot) -> ObservationSnapshot:
        """Return ``truth`` with error on arrivals, transfer counts and loads.

        Other fields (delays, waiting counts, walk times) are copied unchanged.
        """
        # A hold delays a departure but never changes its scheduled time, so
        # this names the same decision in both runs of a pair
        decision = (truth.train_id, truth.platform_id, truth.scheduled_departure_s)
        arrival_z: dict[str, float] = {}
        draw = _decision_draw(self._draw, decision)
        trains = self._trains(truth.trains, truth.time_s, draw, arrival_z)
        transfers = tuple(
            self._transfer(group, draw) for group in truth.incoming_transfers
        )
        if not truth.future_visits and not truth.headway_visits:
            return _updated(truth, trains=trains, incoming_transfers=transfers)
        departures: dict[str, float] = {}
        visits = self._visits(
            truth.future_visits, truth.time_s, draw, arrival_z, departures
        )
        headways = self._visits(
            truth.headway_visits, truth.time_s, draw, arrival_z, departures
        )
        # Use the same bounded forecast in both representations of a next stop.
        next_arrivals = {}
        for visit in (*visits, *headways):
            if not visit.arrived:
                next_arrivals.setdefault(
                    (visit.train_id, visit.platform_id), visit.arrival_s
                )
        trains = tuple(
            _copy_train(
                train,
                next_arrivals.get(
                    (train.train_id, train.next_platform_id), train.predicted_arrival_s
                ),
                train.onboard_load,
            )
            for train in trains
        )
        return _updated(
            truth,
            trains=trains,
            incoming_transfers=transfers,
            future_visits=visits,
            headway_visits=headways,
        )

    def _visits(
        self,
        source: tuple[FutureVisit, ...],
        now_s: float,
        draw: Callable[..., float],
        arrival_z: dict[str, float],
        departures: dict[str, float],
    ) -> tuple[FutureVisit, ...]:
        """Project correlated forecasts onto each train's chronological route."""
        visits = []
        for visit in source:
            previous_s = departures.get(visit.train_id, now_s)
            estimated = self._visit(visit, now_s, draw, arrival_z, previous_s)
            departures[visit.train_id] = estimated.departure_s
            visits.append(estimated)
        return tuple(visits)

    def _visit(
        self,
        visit: FutureVisit,
        now_s: float,
        draw: Callable[..., float],
        arrival_z: dict[str, float],
        previous_s: float,
    ) -> FutureVisit:
        """Forecast future visits through the same horizon error model (#61).

        Shift arrival and departure together to preserve dwell. An arrival
        already observed is known. One draw per train retains correlation as
        sigma grows with the horizon. Bound forecasts by known timing and the
        preceding departure: extreme negative draws can otherwise invert stops.
        """
        if visit.arrived or visit.arrival_s <= now_s:
            return visit
        if visit.train_id not in arrival_z:
            arrival_z[visit.train_id] = draw("arrival", visit.train_id)
        sigma = arrival_sigma_s(visit.arrival_s - now_s)
        error = self.settings.arrival_kappa * sigma * arrival_z[visit.train_id]
        arrival = visit.arrival_s + error
        if self.settings.arrival_kappa:
            arrival = max(arrival, now_s, previous_s, visit.earliest_arrival_s)
        shift = arrival - visit.arrival_s
        return _copy_visit(visit, arrival, visit.departure_s + shift)

    def _trains(
        self,
        trains: tuple[TrainState, ...],
        now_s: float,
        draw: Callable[..., float],
        arrival_z: dict[str, float],
    ) -> tuple[TrainState, ...]:
        """Batch the numeric arithmetic, keeping the scalar extension path.

        Only the run's own keyed source (a ``BoundDraw``) is batched: its draws
        depend only on their key, so drawing every load and arrival first gives
        the same values as one train at a time. Any other callable keeps main's
        contract, one call per value in train order, because it may be stateful
        or slow. The compiled kernel reads the load-then-arrival layout.
        """
        rows = None
        if isinstance(draw, BoundDraw):
            rows = _numeric_trains(trains, now_s, self._train_rows)
        if rows is not None and self._numeric_settings():
            draws = _train_draws(draw, trains, rows)
            # Keyed draws are plain floats; this guards the compiled arithmetic
            # if that ever changes. Re-drawing a pure keyed source is harmless.
            if all(type(z) is float for z in draws):
                return self._batched(trains, rows, draws, now_s, arrival_z)
        return tuple(self._train(t, now_s, draw, arrival_z) for t in trains)

    def _numeric_settings(self) -> bool:
        """Large multipliers stay on Python arithmetic, so round fits in int64."""
        return max(self.settings.arrival_kappa, self.settings.load_kappa) <= 1e4

    def _batched(
        self,
        trains: tuple[TrainState, ...],
        rows: list[tuple[float, ...]],
        draws: list[float],
        now_s: float,
        arrival_z: dict[str, float],
    ) -> tuple[TrainState, ...]:
        """Run the compiled arithmetic and copy its results into train states."""
        from simulator.control.compiled_prediction import train_values

        values = train_values(
            np.asarray(rows),
            np.asarray(draws),
            float(now_s),
            self.settings.arrival_kappa,
            self.settings.load_kappa,
            COUNT_RELATIVE_SIGMA,
            ARRIVAL_SIGMA_SCALE_S,
            ARRIVAL_SIGMA_OFFSET_MIN,
        )
        result = []
        for train, row in zip(trains, values.tolist(), strict=True):
            arrival = train.predicted_arrival_s
            if arrival is not None:
                arrival, arrival_z[train.train_id] = row[0], row[2]
            result.append(_copy_train(train, arrival, int(row[1])))
        return tuple(result)

    def _train(
        self,
        train: TrainState,
        now_s: float,
        draw: Callable[..., float],
        arrival_z: dict[str, float],
    ) -> TrainState:
        z_load = draw("load", train.train_id)
        load = _scaled(train.onboard_load, self.settings.load_kappa, z_load)
        arrival_s = train.predicted_arrival_s
        if arrival_s is not None:
            sigma = arrival_sigma_s(arrival_s - now_s)
            z = draw("arrival", train.train_id)
            arrival_z[train.train_id] = z
            error_s = sigma * z
            arrival_s = arrival_s + self.settings.arrival_kappa * error_s
        return _copy_train(train, arrival_s, load)

    def _transfer(
        self, group: IncomingTransfer, draw: Callable[..., float]
    ) -> IncomingTransfer:
        # One draw scales both counts, so still walking <= group size holds
        z = draw("transfer", group.group_id)
        kappa = self.settings.transfer_kappa
        return _updated(
            group,
            passenger_count=_scaled(group.passenger_count, kappa, z),
            group_size=_scaled(group.group_size, kappa, z),
        )


def _scaled(value: int, kappa: float, z: float) -> int:
    """A count with relative error ``kappa * 10% * z``, rounded, never below 0."""
    return max(0, round(value * (1.0 + kappa * COUNT_RELATIVE_SIGMA * z)))


def _decision_draw(draw: Callable[..., float], decision: tuple) -> Callable[..., float]:
    """Return ``draw`` with this decision's key fixed in front of every call.

    The run passes ``partial(streams.keyed_normal, name)``. For exactly that
    form the stream manager hashes the shared key start once per decision
    (#412), and the numbers are identical. Any other callable is wrapped as is.
    """
    func = getattr(draw, "func", None)
    if (
        type(draw) is partial
        and not draw.keywords
        and getattr(func, "__func__", None) is StreamManager.keyed_normal
    ):
        return func.__self__.keyed_normal_from(*draw.args, *decision)
    return partial(draw, *decision)


@runtime_checkable
class BoundDraw(Protocol):
    """The run's keyed draw, whose values depend only on their key.

    ``bind(*more)`` returns the same kind of draw with ``more`` fixed at the
    start of every key. Only draws of this kind are safe to batch, because
    calling them early or in a different order cannot change any value.
    """

    def __call__(self, *key: str | float) -> float:
        """Return the standard normal value for ``key``."""
        ...

    def bind(self, *more: str | float) -> Callable[..., float]:
        """Return this draw with ``more`` fixed in front of every key."""
        ...


def _train_draws(
    draw: BoundDraw, trains: tuple[TrainState, ...], rows: list[tuple[float, ...]]
) -> list[float]:
    """Every train's load draw, then its arrival draw if it has a next stop.

    The kernel reads them in that interleaved order. Binding the value kind
    once means the key's shared start is hashed once per kind, not per train.
    The run's own draws are computed in one compiled call with identical
    values (#414); other draws and key types keep one call per value.
    """
    from simulator.engine.compiled_keys import interleaved_normals

    load = draw.bind("load")
    arrival = draw.bind("arrival")
    ids = [train.train_id for train in trains]
    compiled = interleaved_normals(load, arrival, ids, [row[2] for row in rows])
    if compiled is not None:
        return compiled
    draws = []
    for train, row in zip(trains, rows, strict=True):
        draws.append(load(train.train_id))
        if row[2]:
            draws.append(arrival(train.train_id))
    return draws


def _numeric_trains(
    trains: tuple[TrainState, ...],
    now_s: float,
    cache: dict[int, tuple[TrainState, tuple[float, ...]]],
) -> list[tuple[float, ...]] | None:
    """Keep extension types, huge values and nonfinite inputs on Python arithmetic.

    Small populations are not worth a compiled call. Cached positions require
    identical frozen objects: reorderings and changed values miss rather than
    hashing train IDs or all dataclass fields. Retain at most 8192 rows even
    when callers replace their entire train population.
    """
    if len(trains) < 32 or not math.isfinite(now_s) or abs(now_s) > 1e9:
        return None
    rows = []
    for index, train in enumerate(trains):
        previous = cache.get(index)
        if previous is not None and previous[0] is train:
            rows.append(previous[1])
            continue
        row = _numeric_train_row(train)
        if row is None:
            return None
        if index < 8192:
            cache[index] = (train, row)
        rows.append(row)
    return rows


def _numeric_train_row(train: TrainState) -> tuple[float, ...] | None:
    """Validate a fixed-schema input before it can reach int64 arithmetic."""
    if (
        type(train) is not TrainState
        or type(train.onboard_load) is not int
        or not 0 <= train.onboard_load <= 1e9
    ):
        return None
    arrival = train.predicted_arrival_s
    if arrival is not None and (
        type(arrival) not in (int, float)
        or not math.isfinite(arrival)
        or abs(arrival) > 1e9
    ):
        return None
    return (
        float(train.onboard_load),
        float(arrival) if arrival is not None else 0.0,
        float(arrival is not None),
    )


def _copy_train(train: TrainState, arrival_s: float | None, load: int) -> TrainState:
    """Copy the fixed train schema without rediscovering dataclass fields.

    Fields are passed by position, so test_prediction_copy pins the field
    order. Full-day observations create millions of these values. Keep subclass
    handling on dataclasses.replace so extensions retain their concrete type
    and extra fields. Random draws and arithmetic remain in the caller.
    """
    if (
        load == train.onboard_load
        and type(load) is type(train.onboard_load)
        and _same_number(arrival_s, train.predicted_arrival_s)
    ):
        return train
    if type(train) is not TrainState:
        return _updated(train, predicted_arrival_s=arrival_s, onboard_load=load)
    return TrainState(
        train.train_id,
        train.line_id,
        train.next_platform_id,
        arrival_s,
        train.scheduled_departure_s,
        train.delay_s,
        load,
        train.capacity,
    )


def _same_number(first: float | None, second: float | None) -> bool:
    """Reuse frozen values only when type and signed-zero representation match."""
    if first is second:
        return True
    if first is None or second is None:
        return False
    if type(first) is not type(second) or first != second:
        return False
    # 0.0 == -0.0, so a zero must also match its sign
    return math.copysign(1, first) == math.copysign(1, second)


def _copy_visit(
    visit: FutureVisit, arrival_s: float, departure_s: float
) -> FutureVisit:
    """Copy a fixed forecast schema, preserving subclass extension fields.

    Positional like ``_copy_train``; its field order is pinned by a test too.
    """
    if type(visit) is not FutureVisit:
        return _updated(visit, arrival_s=arrival_s, departure_s=departure_s)
    return FutureVisit(
        visit.train_id,
        visit.trip_index,
        visit.stop_index,
        visit.station_id,
        visit.platform_id,
        arrival_s,
        departure_s,
        visit.scheduled_arrival_s,
        visit.scheduled_departure_s,
        visit.can_hold,
        visit.skips_departure,
        visit.recovery_s,
        visit.arrived,
        visit.earliest_arrival_s,
    )
