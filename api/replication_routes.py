# AI contribution: 50% or more AI-generated
"""Routes that run R paired holding/no-holding replications (US-6.2).

`/simulation/replication-comparison` (#438) reports the paired difference
D_bar; `/simulation/paired-comparison` (#280) adds each strategy's own time
to depart. They share one request model and one error mapping, and live here
rather than in `api.main` to keep that file under the team's 500-line limit.
`/simulation/max-hold-recommendation` (#476) also runs many runs of one
request, so it shares the error mapping too.
"""

import logging
from collections.abc import Iterator
from contextlib import contextmanager

from fastapi import FastAPI, HTTPException, Request
from pydantic import ConfigDict, Field, field_validator

from api.max_hold_recommendation import (
    MaxHoldRecommendation,
    SweepUnavailableError,
    recommend_max_hold,
)
from api.paired_comparison import PairedComparisonResponse, run_paired_comparison
from api.run_limits import RunLimits, SimulatedHoursError, client_address
from api.simulation_replication import (
    CONFIDENCE_LEVELS,
    DEFAULT_CONFIDENCE_LEVEL,
    DEFAULT_DETECTABLE_DIFFERENCE_S,
    MAX_REPLICATIONS,
    ReplicationComparisonResponse,
    run_replications,
)
from api.simulation_run import (
    SimulationRunRequest,
    SimulationRunService,
    UnknownConnectionError,
)
from simulator.engine.runner import RunError

log = logging.getLogger(__name__)

# What both routes can answer besides 200, for the OpenAPI page
_RESPONSES = {
    404: {"description": "Unknown connection"},
    422: {"description": "Invalid settings, or more simulated hours than allowed"},
    500: {"description": "Simulation replication failed"},
}


class ReplicationRequest(SimulationRunRequest):
    """A simulation-run request plus how many paired replications to run."""

    model_config = ConfigDict(extra="forbid")

    replications: int = Field(ge=1, le=MAX_REPLICATIONS)
    # Section 10's two-sided confidence level for the paired-difference
    # interval. Only levels with an exact t table are accepted (#279).
    confidence_level: float = DEFAULT_CONFIDENCE_LEVEL
    # Section 10's delta, in seconds, for the replication count (#439)
    detectable_difference_s: float = Field(
        default=DEFAULT_DETECTABLE_DIFFERENCE_S, gt=0, allow_inf_nan=False
    )

    @field_validator("confidence_level")
    @classmethod
    def validate_confidence_level(cls, value: float) -> float:
        """Reject a level the t tables do not cover, naming the allowed ones."""
        if value not in CONFIDENCE_LEVELS:
            raise ValueError(f"must be one of {CONFIDENCE_LEVELS}")
        return value


@contextmanager
def _replication_errors(settings: SimulationRunRequest) -> Iterator[None]:
    """Answer an unknown connection with 404, too many simulated hours or a
    sweep that cannot run with 422 and a simulator, file or value failure with
    a logged 500."""
    try:
        yield
    except UnknownConnectionError as error:
        raise HTTPException(status_code=404, detail=str(error)) from error
    except (SimulatedHoursError, SweepUnavailableError) as error:
        raise HTTPException(status_code=422, detail=str(error)) from error
    except (OSError, RunError, ValueError) as error:
        log.exception(
            "simulation replication failed for connection %s",
            settings.connection_id,
        )
        raise HTTPException(
            status_code=500, detail="Simulation replication failed"
        ) from error


def add_replication_routes(
    application: FastAPI, simulation_runs: SimulationRunService, limits: RunLimits
) -> None:
    """Register the replication and recommendation routes. Each enters
    `limits.guard` once, so it can also return 429, 503 or 504 (see
    `api.main._add_limit_handlers`)."""

    @application.post(
        "/simulation/replication-comparison", tags=["simulation"], responses=_RESPONSES
    )
    def compare_replications(
        request: Request, settings: ReplicationRequest
    ) -> ReplicationComparisonResponse:
        """Run R paired holding/no-holding replications (US-6.2, #438).

        Each replication's seed is spawned from one SeedSequence, built from
        the request's master_seed, so replication r of both sides shares its
        random scenario (Mathematical Foundations sections 9 and 10). Only
        each replication's summary is kept, never its event log.
        """
        with _replication_errors(settings), limits.guard(client_address(request)):
            return run_replications(
                simulation_runs,
                settings,
                settings.replications,
                confidence_level=settings.confidence_level,
                detectable_difference_s=settings.detectable_difference_s,
            )

    @application.post(
        "/simulation/paired-comparison", tags=["simulation"], responses=_RESPONSES
    )
    def compare_paired(
        request: Request, settings: ReplicationRequest
    ) -> PairedComparisonResponse:
        """Run R paired replications and report both strategies (#280).

        Returns the same summaries and D_bar statistics as the replication
        comparison, plus each strategy's mean time to depart, overall and per
        5-minute bucket, each with its section 10 interval. Holding helps when
        D_bar's interval lies below zero; the per-strategy intervals describe
        each strategy on its own.
        """
        with _replication_errors(settings), limits.guard(client_address(request)):
            return run_paired_comparison(
                simulation_runs,
                settings,
                settings.replications,
                confidence_level=settings.confidence_level,
                detectable_difference_s=settings.detectable_difference_s,
            )

    @application.post(
        "/simulation/max-hold-recommendation",
        tags=["simulation"],
        responses=_RESPONSES,
    )
    def recommend_hold(
        request: Request, settings: SimulationRunRequest
    ) -> MaxHoldRecommendation:
        """Sweep max_hold_time and recommend the best value (US-12.1, #476).

        Runs the holding strategy once per allowed max_hold_time with one seed
        and returns each value's time saved, time lost and net, in
        passenger-seconds, and the value with the best net above 0, if any.
        Coordinated (rolling horizon) is refused with 422.
        """
        with _replication_errors(settings), limits.guard(client_address(request)):
            return recommend_max_hold(simulation_runs, settings)
