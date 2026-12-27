# AI contribution: 50% or more AI-generated
"""Recommend a maximum hold for the summary board (US-12.1, #476).

The sweep runs the holding strategy once for every max_hold_time in its
configured range (PARAMETER_RANGES, 5 to 90 s in 5 s steps), changing only that
setting through the sensitivity runner and keeping one seed. Each run is
compared with one no-holding run of the same seed, which max_hold_time cannot
change. A value's net passenger-seconds is time saved minus time lost, both as
`api.simulation_summary` defines them, and the recommended value is the one
with the largest net. A tie goes to the shorter hold, since it delays riders
on board less for the same result. Not holding has a net of 0, so nothing is
recommended unless the best net is above 0. Coordinated (rolling horizon) is
refused: one of its runs can take close to a minute, so 19 of them cannot fit
in one request's time limit.
"""

import math

from pydantic import BaseModel, Field

from api.passenger_outcomes import match_passengers
from api.run_length import FULL_DAY_DURATION_S
from api.run_limits import check_simulated_hours
from api.sensitivity_analysis import run_with_override
from api.simulation_comparison import paired_requests
from api.simulation_run import SimulationRunRequest, SimulationRunService
from api.simulation_summary import summarize_pair
from simulator.scenario_parameters import PARAMETER_RANGES

# Strategies too slow to run once per swept value within one request
SLOW_STRATEGIES = frozenset({"rolling_horizon"})


class SweepUnavailableError(Exception):
    """The sweep cannot run for these settings; the message says why."""


class MaxHoldPoint(BaseModel):
    """One max_hold_time of the sweep, in seconds and passenger-seconds."""

    max_hold_time_s: float = Field(gt=0)
    time_saved_s: float = Field(ge=0)
    time_lost_s: float | None = Field(ge=0)
    net_s: float | None = Field(
        description="Time saved minus time lost; null when time lost is unknown"
    )


class MaxHoldRecommendation(BaseModel):
    """Every swept value and the one with the best net passenger-seconds."""

    connection_id: str
    holding_strategy: str = Field(min_length=1)
    seed: int = Field(ge=0)
    points: list[MaxHoldPoint]
    recommended_s: float | None = Field(
        description="Null when no value nets more than not holding (0)"
    )


def sweep_values() -> tuple[float, ...]:
    """Every allowed max_hold_time, smallest first."""
    bounds = PARAMETER_RANGES["max_hold_time"]
    count = round((bounds.maximum - bounds.minimum) / bounds.step)
    return tuple(bounds.minimum + i * bounds.step for i in range(count + 1))


def best_value(points: list[MaxHoldPoint]) -> float | None:
    """The value with the largest net above 0; the shorter hold wins a tie."""
    known = [p for p in points if p.net_s is not None and p.net_s > 0]
    if not known:
        return None
    return max(known, key=lambda p: (p.net_s, -p.max_hold_time_s)).max_hold_time_s


def recommend_max_hold(
    service: SimulationRunService, request: SimulationRunRequest
) -> MaxHoldRecommendation:
    """Run the sweep for these settings and recommend a maximum hold.

    Raises `UnknownConnectionError`, `SimulatedHoursError` and
    `SweepUnavailableError` before any run starts; simulator and file errors
    propagate, as for paired replications.
    """
    if request.strategy in SLOW_STRATEGIES:
        raise SweepUnavailableError(
            "The max hold recommendation is not available for the Coordinated "
            "strategy: its runs are too slow to sweep in one request"
        )
    scenario = service.starting_conditions(request.connection_id)
    duration_s = (
        FULL_DAY_DURATION_S if request.run_length == "full_day" else scenario.duration_s
    )
    values = sweep_values()
    # One run per value plus the no-holding run; the cap counts runs in pairs
    check_simulated_hours(math.ceil((len(values) + 1) / 2), duration_s)
    seed = scenario.master_seed if request.master_seed is None else request.master_seed
    holding_request, baseline_request = paired_requests(
        request.model_copy(update={"master_seed": seed})
    )
    no_holding = service.run_without_cache(baseline_request)
    points = []
    for value in values:
        holding = run_with_override(
            service, holding_request, "max_hold_time", value, seed
        )
        matched = match_passengers(
            holding.passenger_outcomes, no_holding.passenger_outcomes
        )
        summary = summarize_pair(holding, no_holding, matched, holding.duration_s)
        lost = summary.time_lost_s
        points.append(
            MaxHoldPoint(
                max_hold_time_s=value,
                time_saved_s=summary.time_saved_s,
                time_lost_s=lost,
                net_s=None if lost is None else summary.time_saved_s - lost,
            )
        )
    return MaxHoldRecommendation(
        connection_id=request.connection_id,
        holding_strategy=holding_request.strategy,
        seed=seed,
        points=points,
        recommended_s=best_value(points),
    )
