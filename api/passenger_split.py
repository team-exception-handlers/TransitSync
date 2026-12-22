# AI contribution: 50% or more AI-generated
"""Passengers helped or harmed by holding, from matched paired outcomes (#284).

For each passenger D = Y_hold - Y_no_hold (Mathematical Foundations section 9),
where Y is their time to depart: from alighting in the no-holding run to
leaving on their connecting train (#280). Both sides start from that same
alighting, so D is simply the gap between their two departures. Negative D
means holding got them out sooner. Changes within the threshold are noise.
Someone still waiting when one run ends leaves after it there, so the run end
stands in for that departure and their D is a lower bound on the real change.
"""

import math
from collections.abc import Sequence
from statistics import fmean
from typing import Literal, NamedTuple

from pydantic import BaseModel, Field

from api.passenger_outcomes import MatchedPassenger

# A change of 30 s or less counts as unaffected. Assumed until the team
# confirms it (US-6.3); its label and source are in parameter_provenance.json
UNAFFECTED_THRESHOLD_S = 30.0

Group = Literal["better_off", "worse_off", "unaffected"]


class PassengerSplit(BaseModel):
    """Group counts and the time each changed group gained or lost, in seconds."""

    better_off: int
    worse_off: int
    unaffected: int
    not_compared: int = Field(
        description="Passengers missing from a run or who left in neither, so D "
        "is unknown"
    )
    left_in_one_run: int = Field(
        description="Passengers who left in one run only; they are in a group "
        "above, with the run end as their other departure"
    )
    # Sent so the Compare screen replays the split with the same value (#242)
    unaffected_threshold_s: float = Field(
        description="Largest change, either way, that still counts as unaffected"
    )
    total_time_saved_s: float
    total_time_lost_s: float
    average_time_saved_s: float | None
    average_time_lost_s: float | None


class PassengerRow(NamedTuple):
    """One passenger of a paired run, kept even if they never left (#545).

    Someone who had not left by the run end may be walking, on the platform,
    or on a train that has not left yet.
    """

    # When they got off the feeder without holding, in seconds from run start
    alighting_s: float
    # (Y_hold, Y_no_hold) in seconds, or None when they left in neither run
    times_s: tuple[float, float] | None
    left_with_holding: bool
    left_without_holding: bool


class TimeToDepartMeans(BaseModel):
    """Mean time to depart of one paired run, over the same passengers as D."""

    holding_mean_s: float = Field(
        description="Mean seconds from alighting in the no-holding run to "
        "leaving on the connecting train, with the holding strategy"
    )
    no_holding_mean_s: float = Field(description="The same mean without holding")


def _departure_pair(
    passenger: MatchedPassenger, run_end_s: float
) -> tuple[float, float] | None:
    """When they left with and without holding, or None when not comparable.

    None when they are missing from a run or left in neither. D and the time
    to depart both come from here, so they always cover the same passengers.
    """
    held, baseline = passenger.selected_strategy, passenger.without_holding
    if held is None or baseline is None:
        return None
    if held.departure_s is None and baseline.departure_s is None:
        return None
    # Still waiting at one run's end: they leave after run_end_s in that run,
    # so using it understates how much they gained or lost, never overstates
    held_s = run_end_s if held.departure_s is None else held.departure_s
    baseline_s = run_end_s if baseline.departure_s is None else baseline.departure_s
    return held_s, baseline_s


def outcome_difference(passenger: MatchedPassenger, run_end_s: float) -> float | None:
    """D in seconds, or None when they are missing from a run or left in neither."""
    departures = _departure_pair(passenger, run_end_s)
    if departures is None:
        return None
    held_s, baseline_s = departures
    return held_s - baseline_s


def time_to_depart(
    passenger: MatchedPassenger, run_end_s: float
) -> tuple[float, float] | None:
    """Y with holding and without, in seconds, for the same passengers as D.

    Both are measured from when they alighted in the no-holding run, so a
    hold that delays their feeder counts against holding, and Y_hold - Y_no_hold
    is D up to rounding (#280).
    """
    departures = _departure_pair(passenger, run_end_s)
    if departures is None:
        return None
    # _departure_pair returned a pair, so the no-holding side exists
    origin_s = passenger.without_holding.alighting_s
    held_s, baseline_s = departures
    return held_s - origin_s, baseline_s - origin_s


def passenger_row(passenger: MatchedPassenger, run_end_s: float) -> PassengerRow | None:
    """Their row, or None when they are missing from a run.

    If they left in one run only, the run end stands in for the other departure
    in `times_s`. If they left in neither, they have no times.
    """
    held, baseline = passenger.selected_strategy, passenger.without_holding
    if held is None or baseline is None:
        return None
    return PassengerRow(
        alighting_s=baseline.alighting_s,
        times_s=time_to_depart(passenger, run_end_s),
        left_with_holding=held.departure_s is not None,
        left_without_holding=baseline.departure_s is not None,
    )


def time_to_depart_means(
    matched: Sequence[MatchedPassenger], run_end_s: float
) -> TimeToDepartMeans | None:
    """Average `time_to_depart` per strategy, or None with nobody to compare.

    Both comparison endpoints report these means, so one run and the average
    of several runs always measure the same thing (#278).
    """
    times = [
        pair
        for passenger in matched
        if (pair := time_to_depart(passenger, run_end_s)) is not None
    ]
    if not times:
        return None
    return TimeToDepartMeans(
        holding_mean_s=fmean(held for held, _ in times),
        no_holding_mean_s=fmean(baseline for _, baseline in times),
    )


def classify(difference_s: float) -> Group:
    """Put one D in a group; exactly the threshold still counts as unaffected."""
    if difference_s < -UNAFFECTED_THRESHOLD_S:
        return "better_off"
    if difference_s > UNAFFECTED_THRESHOLD_S:
        return "worse_off"
    return "unaffected"


def _left_in_one_run(passenger: MatchedPassenger) -> bool:
    """True when exactly one run has a departure for this passenger."""
    held, baseline = passenger.selected_strategy, passenger.without_holding
    if held is None or baseline is None:
        return False
    return (held.departure_s is None) != (baseline.departure_s is None)


def split_passengers(
    matched: Sequence[MatchedPassenger], run_end_s: float
) -> PassengerSplit:
    """Count each group and total and average the time saved and lost.

    ``run_end_s`` is when both runs stop, in seconds from their start.
    """
    differences = [outcome_difference(passenger, run_end_s) for passenger in matched]
    known = [d for d in differences if d is not None]
    # Saved time is stored positive, so totals and averages read as gains
    saved = [-d for d in known if classify(d) == "better_off"]
    lost = [d for d in known if classify(d) == "worse_off"]
    return PassengerSplit(
        better_off=len(saved),
        worse_off=len(lost),
        unaffected=len(known) - len(saved) - len(lost),
        not_compared=len(differences) - len(known),
        left_in_one_run=sum(_left_in_one_run(passenger) for passenger in matched),
        unaffected_threshold_s=UNAFFECTED_THRESHOLD_S,
        total_time_saved_s=math.fsum(saved),
        total_time_lost_s=math.fsum(lost),
        average_time_saved_s=fmean(saved) if saved else None,
        average_time_lost_s=fmean(lost) if lost else None,
    )
