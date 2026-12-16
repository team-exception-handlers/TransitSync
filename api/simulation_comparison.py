# AI contribution: 50% or more AI-generated
"""Pair a holding run with a no-holding run of one connection (US-4.1).

A Facade over ``SimulationRunService``: both runs share its cache and the
scenario's master seed (common random numbers), so they differ only in holding.
The response also splits the pair's passengers into better off, worse off and
unaffected (US-6.3, #285). That split is from one seed. #285 names the US-6.2
replicated comparison (#274), which does not exist yet; it should call
``split_passengers`` once per replication rather than reuse this response.

Given a runner from ``api.run_pool``, the two sides run at the same time in
separate worker processes (#334). Matching and the split stay in the API
process, so only how the pair runs changes, not what the response holds.
"""

from __future__ import annotations

from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor

from pydantic import BaseModel, ConfigDict, Field

from api.connection_time_distribution import (
    ConnectionTimeDistribution,
    compute_connection_time_distribution,
)
from api.passenger_outcomes import match_passengers
from api.passenger_split import (
    PassengerSplit,
    TimeToDepartMeans,
    split_passengers,
    time_to_depart_means,
)
from api.simulation_run import SimulationRunRequest, SimulationRunService
from api.simulation_summary import SimulationSummary, summarize_pair
from api.station_view import SimulationRunResponse

# Holding side when Scenario setup still selects "no_control".
DEFAULT_HOLDING_STRATEGY = "connection_protection"
NO_HOLDING_STRATEGY = "no_control"
# Dropped from the baseline so moving these sliders reuses its cached run.
CONTROL_ONLY_FIELDS = frozenset(
    {"irregularity_threshold", "error_magnitude", "max_hold_time"}
)


class ComparisonDistributions(BaseModel):
    """Connection-time distributions for the two runs in one paired comparison."""

    holding: ConnectionTimeDistribution
    no_holding: ConnectionTimeDistribution


class SimulationComparisonResponse(BaseModel):
    """Both runs plus their shared date (ISO), seed and duration (seconds)."""

    model_config = ConfigDict(extra="forbid")

    holding: SimulationRunResponse
    no_holding: SimulationRunResponse
    holding_strategy: str = Field(min_length=1)
    service_date: str = Field(min_length=10, max_length=10)
    master_seed: int = Field(ge=0)
    duration_s: float = Field(gt=0, allow_inf_nan=False)
    passenger_split: PassengerSplit
    # US-6.2: covers the passengers in the split's three groups; null when empty
    time_to_depart: TimeToDepartMeans | None
    # US-12.1: the headline, time saved against time lost and the holds used
    summary: SimulationSummary
    distributions: ComparisonDistributions


def paired_requests(
    request: SimulationRunRequest,
) -> tuple[SimulationRunRequest, SimulationRunRequest]:
    """Return ``(holding, no_holding)`` requests for one set of settings.

    Holding keeps the chosen strategy, or ``DEFAULT_HOLDING_STRATEGY`` for no
    control. Connection, demand and disruption are the same on both sides.
    """
    holding = request
    if request.strategy == NO_HOLDING_STRATEGY:
        # No adaptive threshold to drop: validation rejects one on no control.
        holding = request.model_copy(update={"strategy": DEFAULT_HOLDING_STRATEGY})
    return holding, no_holding_request(request)


def no_holding_request(request: SimulationRunRequest) -> SimulationRunRequest:
    """Return the no-control baseline, shared by both comparison endpoints."""
    baseline_fields = request.model_dump(exclude=CONTROL_ONLY_FIELDS)
    baseline_fields["strategy"] = NO_HOLDING_STRATEGY
    return SimulationRunRequest.model_validate(baseline_fields)


def run_comparison(
    service: SimulationRunService,
    request: SimulationRunRequest,
    runner: Callable[[SimulationRunRequest], SimulationRunResponse] | None = None,
) -> SimulationComparisonResponse:
    """Run (or reuse from cache) both sides of a comparison.

    Without ``runner`` both sides run one after the other in this process.
    With one, they run at the same time through it (#334); either way each
    side goes through the service's cache, so a side that is cached or
    already running is never run twice.

    Raises ``UnknownConnectionError`` for an unknown connection; simulator and
    file errors propagate to the route, as for a single run.
    """
    holding_request, baseline_request = paired_requests(request)
    # Looked up first so an unknown connection fails before any run starts.
    scenario = service.starting_conditions(request.connection_id)
    if runner is None:
        holding = service.run(holding_request)
        no_holding = service.run(baseline_request)
    else:
        holding, no_holding = _run_pair(
            service, holding_request, baseline_request, runner
        )
    # Sides that are not one pair raise ValueError, which the route logs as a 500
    matched = match_passengers(
        holding.passenger_outcomes, no_holding.passenger_outcomes
    )
    return SimulationComparisonResponse(
        holding=holding,
        no_holding=no_holding,
        passenger_split=split_passengers(matched, float(scenario.duration_s)),
        time_to_depart=time_to_depart_means(matched, float(scenario.duration_s)),
        summary=summarize_pair(
            holding, no_holding, matched, float(scenario.duration_s)
        ),
        holding_strategy=holding_request.strategy,
        service_date=scenario.service_date.isoformat(),
        # The seed the runs used, so the response can reproduce its own result
        master_seed=(
            scenario.master_seed if request.master_seed is None else request.master_seed
        ),
        duration_s=float(scenario.duration_s),
        distributions=ComparisonDistributions(
            holding=compute_connection_time_distribution(
                holding.passenger_outcomes,
            ),
            no_holding=compute_connection_time_distribution(
                no_holding.passenger_outcomes,
            ),
        ),
    )


def _run_pair(
    service: SimulationRunService,
    holding_request: SimulationRunRequest,
    baseline_request: SimulationRunRequest,
    runner: Callable[[SimulationRunRequest], SimulationRunResponse],
) -> tuple[SimulationRunResponse, SimulationRunResponse]:
    """Return ``(holding, no_holding)``, running both sides at the same time.

    A helper thread waits on the holding side while this thread waits on the
    baseline. The threads only wait; the runs happen in the runner's worker
    processes. An error on either side is raised once both have finished.
    """
    with ThreadPoolExecutor(max_workers=1) as helper:
        holding = helper.submit(service.run, holding_request, runner)
        no_holding = service.run(baseline_request, runner)
        return holding.result(), no_holding
