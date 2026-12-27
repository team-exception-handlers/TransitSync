# AI contribution: 50% or more AI-generated
"""One summary of a paired holding and no-holding run (US-12.1, #478, #479).

The headline is connections gained: connections made with holding minus
without. Time saved counts only passengers who boarded a held train while it
was held, so they connected because of the hold; each saves how much later
they would have left without holding. Time lost is L x delta for each hold
(Mathematical Foundations section 1): the held train's true onboard load at
the decision times the hold's extra delay over the no-hold departure (#435).
A hold that ends inside a mandatory wait (a suspension or the minimum gap)
makes the train leave no later, so it costs the people on board nothing.
All times are in passenger-seconds.
"""

import math
from collections.abc import Sequence
from statistics import median

from pydantic import BaseModel, Field

from api.passenger_outcomes import MatchedPassenger
from api.passenger_split import outcome_difference
from api.station_view import DecisionResponse, SimulationRunResponse


class HoldLengths(BaseModel):
    """Applied holds from the decision log; lengths are null when none was held."""

    count: int = Field(ge=0)
    typical_s: float | None = Field(description="Median applied hold, in seconds")
    longest_s: float | None


class SimulationSummary(BaseModel):
    """Headline, time saved against time lost, and the hold lengths used."""

    connections_made_holding: int = Field(ge=0)
    connections_made_no_holding: int = Field(ge=0)
    connections_gained: int = Field(description="Holding minus no holding")
    connected_by_hold: int = Field(ge=0)
    time_saved_s: float = Field(ge=0)
    time_lost_s: float | None = Field(
        ge=0, description="Null when a held train's onboard load was not recorded"
    )
    holds: HoldLengths


def summarize_holds(decisions: Sequence[DecisionResponse]) -> HoldLengths:
    """Typical (median) and longest applied hold; a refused hold (0 s) is not one."""
    applied = [d.applied_s for d in decisions if d.applied_s > 0]
    return HoldLengths(
        count=len(applied),
        typical_s=median(applied) if applied else None,
        longest_s=max(applied) if applied else None,
    )


def _time_lost(run: SimulationRunResponse) -> float | None:
    """Sum L x extra delay over holds, or None if one has no recorded load."""
    # Each shown decision has one estimates record with the held train's load
    loads = {
        (e.time_s, e.train_id): train.onboard_load.true
        for e in run.estimates
        for train in e.trains
        if train.train_id == e.train_id
    }
    costs = []
    for decision in run.decisions:
        # A refused hold, or one inside a mandatory wait, adds no delay
        if decision.extra_delay_s <= 0:
            continue
        load = loads.get((decision.time_s, decision.train_id))
        if load is None:
            return None
        costs.append(load * decision.extra_delay_s)
    return math.fsum(costs)


def _boarded_during_hold(
    passenger: MatchedPassenger, decisions: Sequence[DecisionResponse]
) -> bool:
    """True when the holding run has them board a train while it was held."""
    held = passenger.selected_strategy
    if held is None or held.boarding_s is None:
        return False
    # A hold starts when the train was due to leave. Boarding at that instant
    # runs before the hold decision (EVENT_PRIORITY), so only boarding in
    # (time, time + applied] would have missed the train without the hold
    return any(
        d.train_id == held.boarded_train_id
        and d.time_s < held.boarding_s <= d.time_s + d.applied_s
        for d in decisions
        if d.applied_s > 0
    )


def summarize_pair(
    holding: SimulationRunResponse,
    no_holding: SimulationRunResponse,
    matched: Sequence[MatchedPassenger],
    run_end_s: float,
) -> SimulationSummary:
    """Build the summary; ``run_end_s`` stands in for anyone who never left."""
    made_holding = holding.passenger_metrics.successful_connections
    made_baseline = no_holding.passenger_metrics.successful_connections
    saved = []
    for passenger in matched:
        if not _boarded_during_hold(passenger, holding.decisions):
            continue
        difference = outcome_difference(passenger, run_end_s)
        # A passenger who would have left as early without holding saved nothing
        if difference is not None and difference < 0:
            saved.append(-difference)
    return SimulationSummary(
        connections_made_holding=made_holding,
        connections_made_no_holding=made_baseline,
        connections_gained=made_holding - made_baseline,
        connected_by_hold=len(saved),
        time_saved_s=math.fsum(saved),
        time_lost_s=_time_lost(holding),
        holds=summarize_holds(holding.decisions),
    )
