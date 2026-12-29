# AI contribution: 50% or more AI-generated
"""Apply the Adapter pattern to build the station-view API response.

The playback schema mirrors the frontend's station view. Passenger positions
are points on the selected transfer path; event and run times are seconds.
The existing response models and adapters exceed 500 lines; this edit only
changes how audit records are consumed, so it does not split the module.
"""

import math
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import asdict
from typing import Annotated, Literal, cast

from pydantic import BaseModel, ConfigDict, Field

from api.passenger_metrics import PassengerMetrics, compute_passenger_metrics
from api.passenger_outcomes import PassengerOutcome, build_passenger_outcomes
from api.passenger_tracks import build_passenger_tracks
from api.station_layout import (
    Connection,
    Platform,
    Point,
    StationLayoutResponse,
)
from api.time_utils import scenario_start_clock_s
from simulator.control.decision_audit import KIND_ESTIMATES, KIND_MODE_SWITCH
from simulator.control.settings import OperatingRulesConfig
from simulator.control.validation import find_rule_violations
from simulator.engine.events import EventType
from simulator.passengers.transfer_component import TransferComponent
from simulator.scenario import Scenario

RULE_ORDER = ("max_hold_exceeded", "headway_violation", "one_hop_violation")
RULE_DESCRIPTIONS = {
    "max_hold_exceeded": (
        "Requested hold exceeds maximum hold time of {max_hold_time:g}s"
    ),
    "headway_violation": (
        "Hold would leave less than minimum safe gap of "
        "{min_safe_gap:g}s between trains"
    ),
    "one_hop_violation": "Target train for the connection is already system-delayed",
}


class PassengerSampleResponse(BaseModel):
    """One map position and phase at a simulation time measured in seconds.

    Position coordinates use the interchange map's pixel space.
    """

    model_config = ConfigDict(extra="forbid")

    time_s: float = Field(ge=0, allow_inf_nan=False)
    position: Point
    phase: Literal["walking", "queued", "waiting", "boarding", "boarded", "missed"]


class PassengerTrackResponse(BaseModel):
    """Map-ready samples for one passenger transfer through a connection.

    Samples are ordered by relative simulation time and retain their group ID.
    """

    model_config = ConfigDict(extra="forbid")

    passenger_id: str = Field(min_length=1)
    group_id: str = Field(min_length=1)
    connection_id: str = Field(min_length=1)
    samples: list[PassengerSampleResponse] = Field(min_length=1)


class TrainMovementResponse(BaseModel):
    """One train arrival or departure at a selected platform.

    Event and scheduled timestamps are shifted to the same run-relative origin.
    """

    model_config = ConfigDict(extra="forbid")

    event_type: Literal["train_arrival", "train_departure"]
    train_id: str = Field(min_length=1)
    station_id: str = Field(min_length=1)
    platform_id: str = Field(min_length=1)
    time_s: float = Field(ge=0, allow_inf_nan=False)
    scheduled_s: float = Field(ge=0, allow_inf_nan=False)


class DecisionResponse(BaseModel):
    """The strategy's requested hold and the safety rules' applied hold.

    Hold durations and event time are seconds relative to the scenario start.
    """

    model_config = ConfigDict(extra="forbid")

    time_s: float = Field(ge=0, allow_inf_nan=False)
    train_id: str = Field(min_length=1)
    station_id: str = Field(min_length=1)
    platform_id: str = Field(min_length=1)
    requested_s: float = Field(ge=0, allow_inf_nan=False)
    applied_s: float = Field(ge=0, allow_inf_nan=False)
    reason: str = Field(min_length=1)


class ModeSwitchResponse(BaseModel):
    """One change of policy by the adaptive strategy (#60).

    Adaptive protects connections until the recent mean headway deviation on a
    line and platform rises above the irregularity threshold, then regulates
    headways instead, and switches back when it falls again. ``time_s`` is in
    seconds from the run start; the deviation and threshold are dimensionless
    (a fraction of the target gap between trains).
    """

    model_config = ConfigDict(extra="forbid")

    time_s: float = Field(ge=0, allow_inf_nan=False)
    train_id: str = Field(min_length=1)
    station_id: str = Field(min_length=1)
    platform_id: str = Field(min_length=1)
    line_id: str = Field(min_length=1)
    from_mode: Literal["connection_protection", "headway_regulation"]
    to_mode: Literal["connection_protection", "headway_regulation"]
    service_irregularity: float = Field(ge=0, allow_inf_nan=False)
    irregularity_threshold: float = Field(ge=0, allow_inf_nan=False)


class SeenTrueResponse(BaseModel):
    """A value as the strategy saw it (with prediction error) and its truth.

    Both are null when there was nothing to predict.
    """

    model_config = ConfigDict(extra="forbid")

    seen: float | None = Field(allow_inf_nan=False)
    true: float | None = Field(allow_inf_nan=False)


class EstimatedTrainResponse(BaseModel):
    """The held train's estimated arrival and onboard load."""

    model_config = ConfigDict(extra="forbid")

    train_id: str = Field(min_length=1)
    predicted_arrival_s: SeenTrueResponse
    onboard_load: SeenTrueResponse


class EstimatedTransferResponse(BaseModel):
    """One transfer group's still-walking count and its total size."""

    model_config = ConfigDict(extra="forbid")

    group_id: str = Field(min_length=1)
    passenger_count: SeenTrueResponse
    group_size: SeenTrueResponse


class EstimatesResponse(BaseModel):
    """What the strategy saw at one shown hold, next to the true values (#39).

    The gap between seen and true grows with the run's error magnitude.
    """

    model_config = ConfigDict(extra="forbid")

    time_s: float = Field(ge=0, allow_inf_nan=False)
    train_id: str = Field(min_length=1)
    station_id: str = Field(min_length=1)
    platform_id: str = Field(min_length=1)
    trains: list[EstimatedTrainResponse]
    transfers: list[EstimatedTransferResponse]


class OperatingRuleResponse(BaseModel):
    """One named operating rule and the action configured for it.

    Descriptions explain the rule in the same units as its configured limit.
    """

    model_config = ConfigDict(extra="forbid")

    name: Literal["max_hold_exceeded", "headway_violation", "one_hop_violation"]
    action: Literal["CLAMP", "REFUSE"]
    description: str = Field(min_length=1)


class OperatingRulesResponse(BaseModel):
    """The active rule limits and configured rule actions.

    Time limits use seconds; each named rule maps to its enforcement action.
    """

    model_config = ConfigDict(extra="forbid")

    max_hold_time: float = Field(gt=0, allow_inf_nan=False)
    min_safe_gap: float = Field(ge=0, allow_inf_nan=False)
    rule_action_map: dict[str, Literal["CLAMP", "REFUSE"]]


class RuleViolationResponse(BaseModel):
    """One place where the run's event log broke an operating rule.

    ``subject_id`` is the held train or the platform with the short gap.
    """

    model_config = ConfigDict(extra="forbid")

    rule: Literal["max_hold_exceeded", "headway_violation"]
    time_s: float = Field(ge=0, allow_inf_nan=False)
    subject_id: str = Field(min_length=1)
    message: str = Field(min_length=1)


class RuleCheckResponse(BaseModel):
    """The post-run check of the whole event log against the run's limits."""

    model_config = ConfigDict(extra="forbid")

    passed: bool
    violations: list[RuleViolationResponse]


class DelayBucketResponse(BaseModel):
    """Average passenger waiting delay in one five-minute simulation bucket."""

    model_config = ConfigDict(extra="forbid")

    start_s: float = Field(ge=0, allow_inf_nan=False)
    end_s: float = Field(gt=0, allow_inf_nan=False)
    average_passenger_delay_s: float = Field(ge=0, allow_inf_nan=False)
    passenger_count: int = Field(ge=0)


class HoldEventResponse(BaseModel):
    """One applied hold that the delay chart can mark on its time axis."""

    model_config = ConfigDict(extra="forbid")

    time_s: float = Field(ge=0, allow_inf_nan=False)
    train_id: str = Field(min_length=1)
    station_id: str = Field(min_length=1)
    platform_id: str = Field(min_length=1)
    applied_s: float = Field(gt=0, allow_inf_nan=False)


class TimeSeriesResponse(BaseModel):
    """Passenger delay and hold events for the complete run horizon."""

    model_config = ConfigDict(extra="forbid")

    start_s: float = Field(ge=0, allow_inf_nan=False)
    end_s: float = Field(gt=0, allow_inf_nan=False)
    bucket_s: float = Field(gt=0, allow_inf_nan=False)
    buckets: list[DelayBucketResponse]
    hold_events: list[HoldEventResponse]


RunId = Annotated[str, Field(pattern=r"^[0-9a-f]{64}$")]


class SimulationRunResponse(StationLayoutResponse):
    """Station-view map data together with one run's dynamic playback records.

    ``start_clock_s`` is local clock time; event timestamps are relative seconds.
    """

    schema_version: Literal[1] = 1
    run_id: RunId
    start_clock_s: float = Field(ge=0, allow_inf_nan=False)
    duration_s: float = Field(gt=0, allow_inf_nan=False)
    # Export metadata (#307), read from the run manifest. Left out of the run
    # body, which stays byte-identical to the #412 references; the run cache
    # keeps them through cache_record() for the results endpoint.
    run_settings: dict[str, object] = Field(exclude=True)
    seed: int = Field(ge=0, exclude=True)
    replication_count: int = Field(ge=1, exclude=True)
    passenger_tracks: list[PassengerTrackResponse]
    passenger_outcomes: list[PassengerOutcome] = Field(default_factory=list)
    passenger_metrics: PassengerMetrics = Field(
        default_factory=lambda data: compute_passenger_metrics(
            data["passenger_outcomes"]
        )
    )
    train_events: list[TrainMovementResponse]
    decisions: list[DecisionResponse]
    # Empty for every strategy except adaptive. Added without a schema bump
    # because older clients ignore the extra key and the default keeps cached
    # payloads without it valid.
    mode_switches: list[ModeSwitchResponse] = Field(default_factory=list)
    # One per shown decision; optional for the same reason as mode_switches
    estimates: list[EstimatesResponse] = Field(default_factory=list)
    rules: list[OperatingRuleResponse]
    operating_rules: OperatingRulesResponse
    # Optional for the same reason as mode_switches: cached payloads lack it.
    rule_check: RuleCheckResponse | None = None
    time_series: TimeSeriesResponse | None = None

    def cache_record(self) -> dict[str, object]:
        """Return the JSON the run cache stores: the body plus export metadata."""
        return self.model_dump(mode="json") | {
            "run_settings": self.run_settings,
            "seed": self.seed,
            "replication_count": self.replication_count,
        }


def build_station_view_response(
    layout: StationLayoutResponse,
    connection: Connection,
    scenario: Scenario,
    event_records: Sequence[dict[str, object]],
    transfers: TransferComponent,
    decision_records: Iterable[dict[str, object]] = (),
    *,
    run_id: str,
    export: Mapping[str, object],
) -> SimulationRunResponse:
    """Adapt static layout and simulator events to the station-view response.

    The validated response combines playback records with static map geometry.
    Passenger positions are interpolated along the selected connection corridor.
    ``decision_records`` are the run's decision-audit records; adaptive mode
    switches and the estimates behind each shown decision are read from them.
    ``export`` holds the run settings, seed and replication count read from
    the run manifest (#307).
    """
    platform_by_id = {platform.platform_id: platform for platform in layout.platforms}
    shown_platforms = {connection.from_platform_id, connection.to_platform_id}
    decisions = _decision_records(event_records, shown_platforms)
    mode_switches, timeline_holds, estimates = _playback_audit(
        decision_records, decisions, shown_platforms
    )
    response = SimulationRunResponse(
        **layout.model_dump(),
        run_id=run_id,
        schema_version=1,
        start_clock_s=scenario_start_clock_s(scenario),
        duration_s=float(scenario.duration_s),
        passenger_outcomes=build_passenger_outcomes(event_records, connection),
        passenger_tracks=build_passenger_tracks(
            event_records,
            transfers,
            connection,
            platform_by_id,
            layout.corridors,
            float(scenario.duration_s),
        ),
        train_events=_train_events(event_records, shown_platforms, platform_by_id),
        decisions=decisions,
        mode_switches=mode_switches,
        estimates=estimates,
        rules=_rule_records(scenario.operating_rules),
        operating_rules=scenario.operating_rules.to_dict(),
        rule_check=_rule_check(event_records, scenario.operating_rules),
        time_series=_time_series_records(
            event_records,
            timeline_holds,
            float(scenario.duration_s),
            shown_platforms,
        ),
        **export,
    )
    return response


def _playback_audit(
    records: Iterable[dict[str, object]],
    decisions: Sequence[dict[str, object]],
    platform_ids: set[str],
) -> tuple[list[dict[str, object]], list[dict[str, object]], list[dict[str, object]]]:
    """Sort one pass over the audit into mode switches, holds and estimates.

    Returns ``(mode_switches, holds, estimates)``. Full-network estimate records
    can dwarf the passenger event log, so each one is cut to the shown decision
    as soon as it is read and every other estimate is dropped. Mode switches and
    holds are small and are kept whole; switches keep their stable time sort.
    """
    shown = _shown_decision_keys(decisions)
    switches: list[dict[str, object]] = []
    holds: list[dict[str, object]] = []
    estimates: list[dict[str, object]] = []
    for record in records:
        kind = record.get("kind")
        if kind == KIND_MODE_SWITCH:
            switches.append(record)
        elif kind == "hold":
            holds.append(record)
        elif kind == KIND_ESTIMATES and _decision_key(record) in shown:
            estimates.append(_cut_estimate(record))
    return _mode_switch_records(switches, platform_ids), holds, estimates


def _rule_check(
    records: Sequence[dict[str, object]], rules: OperatingRulesConfig
) -> RuleCheckResponse:
    """Check every event in the run, not only the shown connection's platforms.

    Uses the run's own limits, so a chosen maximum hold below 300 s is the one
    each hold is checked against.
    """
    found = find_rule_violations(records, rules.max_hold_time, rules.min_safe_gap)
    return RuleCheckResponse(
        passed=not found,
        violations=[RuleViolationResponse(**asdict(item)) for item in found],
    )


def _train_events(
    records: Sequence[dict[str, object]],
    platform_ids: set[str],
    platforms: Mapping[str, Platform],
) -> list[dict[str, object]]:
    """Format selected-platform arrivals and departures for the frontend.

    Engine platform IDs are paired with the corresponding timetable stop IDs.
    """
    movement_types = {EventType.TRAIN_ARRIVAL.value, EventType.TRAIN_DEPARTURE.value}
    return [
        {
            "event_type": record["event_type"],
            "train_id": record["train_id"],
            "station_id": platforms[str(record["platform_id"])].stop_id,
            "platform_id": record["platform_id"],
            "time_s": record["time_s"],
            "scheduled_s": record["scheduled_s"],
        }
        for record in records
        if record.get("event_type") in movement_types
        and record.get("platform_id") in platform_ids
    ]


def _decision_records(
    records: Sequence[dict[str, object]], platform_ids: set[str]
) -> list[dict[str, object]]:
    """Expose applied hold events in the frontend's decision-record shape.

    Events outside the selected connection's two platforms are omitted.
    """
    fields = (
        "time_s",
        "train_id",
        "station_id",
        "platform_id",
        "requested_s",
        "applied_s",
        "reason",
    )
    return [
        {field: record[field] for field in fields}
        for record in records
        if record.get("event_type") == EventType.HOLD.value
        and record.get("platform_id") in platform_ids
    ]


def _mode_switch_records(
    records: Sequence[dict[str, object]], platform_ids: set[str]
) -> list[dict[str, object]]:
    """Keep the adaptive mode switches on the selected connection's platforms.

    Adaptive decides per line and platform across the whole network, so one run
    holds switches at all three interchanges; only the two platforms the
    station view shows are kept, as for hold decisions. Audit records are not
    written in time order, so the result is sorted by time (stable for ties).
    """
    fields = (
        "time_s",
        "train_id",
        "station_id",
        "platform_id",
        "line_id",
        "from_mode",
        "to_mode",
        "service_irregularity",
        "irregularity_threshold",
    )
    switches = [
        {field: record[field] for field in fields}
        for record in records
        if record.get("kind") == KIND_MODE_SWITCH
        and record.get("platform_id") in platform_ids
    ]
    return sorted(switches, key=lambda switch: cast(float, switch["time_s"]))


def _estimate_records(
    records: Iterable[dict[str, object]], decisions: Sequence[dict[str, object]]
) -> list[dict[str, object]]:
    """Keep the estimates taken at each shown decision, cut to that decision.

    The pipeline records every train in the network at every decision (often
    over a thousand), so each record is cut to the held train and the
    transfer groups walking to its platform. The held train is at the
    platform, so only its load is kept: its next arrival is outside the view.
    """
    shown = _shown_decision_keys(decisions)
    return [
        _cut_estimate(record)
        for record in records
        if record.get("kind") == KIND_ESTIMATES and _decision_key(record) in shown
    ]


def _decision_key(record: Mapping[str, object]) -> tuple[object, object, object]:
    """Identify a decision by its time, held train and platform."""
    return (record.get("time_s"), record.get("train_id"), record.get("platform_id"))


def _shown_decision_keys(
    decisions: Sequence[dict[str, object]],
) -> set[tuple[object, object, object]]:
    """The keys of the hold decisions the station view shows."""
    return {_decision_key(decision) for decision in decisions}


def _cut_estimate(record: Mapping[str, object]) -> dict[str, object]:
    """Keep only the held train and the walking groups from one estimate record."""
    trains = cast(list[dict[str, object]], record["trains"])
    return {
        "time_s": record["time_s"],
        "train_id": record["train_id"],
        "station_id": record["station_id"],
        "platform_id": record["platform_id"],
        "trains": [
            {**train, "predicted_arrival_s": {"seen": None, "true": None}}
            for train in trains
            if train["train_id"] == record["train_id"]
        ],
        "transfers": record["transfers"],
    }


def _rule_records(rules: OperatingRulesConfig) -> list[dict[str, str]]:
    """Create ordered, human-readable rule descriptions from configured limits."""
    records = []
    for name in RULE_ORDER:
        records.append(
            {
                "name": name,
                "action": rules.rule_action_map[name],
                "description": RULE_DESCRIPTIONS[name].format(
                    max_hold_time=rules.max_hold_time,
                    min_safe_gap=rules.min_safe_gap,
                ),
            }
        )
    return records


def _time_series_records(
    event_records: Sequence[dict[str, object]],
    decision_records: Sequence[dict[str, object]],
    duration_s: float,
    platform_ids: set[str],
) -> dict[str, object]:
    """Aggregate passenger platform waiting and applied holds over five-minute buckets.

    Passenger delay is the time from reaching a selected-platform queue to boarding
    or being marked missed. Waiting with no terminal event contributes no delay
    value; every bucket still exists so the chart represents the full horizon.
    """
    bucket_s = 300.0
    bucket_count = max(1, math.ceil(duration_s / bucket_s))
    totals = [0.0] * bucket_count
    counts = [0] * bucket_count
    for arrival_s, terminal_s in _platform_waits(event_records, platform_ids):
        if not arrival_s <= terminal_s <= duration_s:
            continue
        bucket = min(int(terminal_s // bucket_s), bucket_count - 1)
        totals[bucket] += max(0.0, terminal_s - arrival_s)
        counts[bucket] += 1

    buckets = [
        _bucket_record(index, bucket_s, duration_s, totals[index], counts[index])
        for index in range(bucket_count)
    ]
    # Decision audit records use hold events too, but mode-switch records remain
    # separate; this fallback accepts raw hold-event records from the engine log.
    hold_events = _applied_holds(
        decision_records, "kind", "hold", platform_ids
    ) or _applied_holds(event_records, "event_type", EventType.HOLD.value, platform_ids)

    return {
        "start_s": 0.0,
        "end_s": duration_s,
        "bucket_s": bucket_s,
        "buckets": buckets,
        "hold_events": hold_events,
    }


def _platform_waits(
    event_records: Sequence[dict[str, object]], platform_ids: set[str]
) -> list[tuple[float, float]]:
    """Pair each passenger's arrival in a shown queue with the end of that wait.

    Times are in seconds. A wait ends at the first boarding or missed
    connection; a passenger lacking either event is left out.
    """
    events_by_passenger: dict[str, list[dict[str, object]]] = {}
    for record in event_records:
        passenger_id = record.get("passenger_id")
        if isinstance(passenger_id, str):
            events_by_passenger.setdefault(passenger_id, []).append(record)

    waits = []
    for passenger_events in events_by_passenger.values():
        arrival = _first_platform_event(
            passenger_events, {EventType.PASSENGER_ARRIVAL.value}, platform_ids
        )
        terminal = _first_platform_event(
            passenger_events,
            {EventType.BOARDING.value, EventType.MISSED_CONNECTION.value},
            platform_ids,
        )
        if arrival is None or terminal is None:
            continue
        waits.append((float(arrival["time_s"]), float(terminal["time_s"])))
    return waits


def _first_platform_event(
    records: Sequence[dict[str, object]],
    event_types: set[str],
    platform_ids: set[str],
) -> dict[str, object] | None:
    """Return the first record of one of ``event_types`` on a shown platform."""
    return next(
        (
            record
            for record in records
            if record.get("event_type") in event_types
            and record.get("platform_id") in platform_ids
        ),
        None,
    )


def _bucket_record(
    index: int, bucket_s: float, duration_s: float, total: float, count: int
) -> dict[str, object]:
    """Describe one delay bucket; the last one stops at the end of the run."""
    return {
        "start_s": index * bucket_s,
        "end_s": min((index + 1) * bucket_s, duration_s),
        "average_passenger_delay_s": total / count if count else 0.0,
        "passenger_count": count,
    }


def _applied_holds(
    records: Sequence[dict[str, object]],
    kind_key: str,
    kind_value: str,
    platform_ids: set[str],
) -> list[dict[str, object]]:
    """Return the holds applied on shown platforms, in time order.

    ``kind_key`` and ``kind_value`` select hold records in either the decision
    audit or the engine's event log.
    """
    return sorted(
        (
            {
                "time_s": record["time_s"],
                "train_id": record["train_id"],
                "station_id": record["station_id"],
                "platform_id": record["platform_id"],
                "applied_s": record["applied_s"],
            }
            for record in records
            if record.get(kind_key) == kind_value
            and record.get("platform_id") in platform_ids
            and float(record.get("applied_s", 0)) > 0
        ),
        key=lambda event: cast(float, event["time_s"]),
    )
