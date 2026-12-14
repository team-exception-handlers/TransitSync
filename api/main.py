# AI contribution: 50% or more AI-generated
"""FastAPI application with health, station-layout, connection and simulation-run
endpoints.
"""

import logging
import threading
from collections.abc import AsyncIterator
from concurrent.futures.process import BrokenProcessPool
from contextlib import asynccontextmanager
from typing import Annotated, Literal

from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field, ValidationError, field_validator

from api.connection_data import (
    ConnectionDataResponse,
    ConnectionSummary,
    index_connections,
    list_connections,
)
from api.passenger_outcomes import PassengerComparison, match_passengers
from api.run_limits import (
    RateLimitedError,
    RunLimits,
    RunTimeoutError,
    ServerBusyError,
)
from api.run_pool import RunPool
from api.run_results import RunResultsResponse
from api.scenario_presets import ScenarioPreset, list_presets
from api.sensitivity_analysis import (
    SensitivityAnalysisResponse,
    SensitivityAnalysisService,
    SensitivityResultsUnavailableError,
)
from api.settings import Settings
from api.simulation_comparison import (
    NO_HOLDING_STRATEGY,
    SimulationComparisonResponse,
    no_holding_request,
    run_comparison,
)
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
from api.station_layout import StationLayoutResponse, load_station_layouts
from api.station_view import RunId, SimulationRunResponse
from api.time_of_day import TIME_OF_DAY_BAND_PATTERN
from simulator.engine.runner import RunError
from simulator.parameter_provenance import load_parameter_provenance

log = logging.getLogger(__name__)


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


class HealthResponse(BaseModel):
    """Typed successful health-check response whose status is always ``ok``."""

    status: Literal["ok"]


def _cached_results(service: SimulationRunService, run_id: str) -> RunResultsResponse:
    """Translate missing or unreadable result sections to API errors."""
    try:
        results = service.results(run_id)
    except ValueError as error:
        log.exception("Invalid cached results for run %s", run_id)
        raise HTTPException(500, "Cached run results are invalid") from error
    if results is None:
        raise HTTPException(404, "Run is not in the cache")
    return results


def _client_address(request: Request) -> str:
    """Identify the caller for the rate limit by the address uvicorn reports."""
    return request.client.host if request.client is not None else "unknown"


def _add_limit_handlers(application: FastAPI, limits: RunLimits) -> None:
    """Turn refused or stopped simulation requests into 429, 503 and 504.

    The messages are safe to show in the web app, and none of them names the
    client's address, which is never logged either.
    """

    @application.exception_handler(RateLimitedError)
    def rate_limited(_request: Request, error: RateLimitedError) -> JSONResponse:
        log.warning("simulation request refused: over %d per minute", error.limit)
        return JSONResponse(
            status_code=429,
            content={
                "detail": f"Too many simulation requests (limit {error.limit} "
                f"per minute). Try again in {error.retry_after_s} s."
            },
            headers={"Retry-After": str(error.retry_after_s)},
        )

    @application.exception_handler(ServerBusyError)
    def server_busy(_request: Request, _error: ServerBusyError) -> JSONResponse:
        log.warning("simulation request refused: every run slot is taken")
        return JSONResponse(
            status_code=503,
            content={
                "detail": "The simulator is busy with other runs. "
                "Try again in a moment."
            },
        )

    @application.exception_handler(RunTimeoutError)
    def run_timed_out(_request: Request, error: RunTimeoutError) -> JSONResponse:
        log.warning("simulation request stopped: %s", error)
        return JSONResponse(
            status_code=504,
            content={
                "detail": f"The simulation took longer than {limits.timeout_s:g} s "
                "and was stopped."
            },
        )


def create_app(settings: Settings | None = None) -> FastAPI:
    """Build the API with explicit or validated process-environment settings.

    Invalid environment configuration raises Pydantic's ``ValidationError``.
    Committed station geometry is validated before the app accepts requests.
    Simulation results and their bounded cache are scoped to this app instance,
    as are the simulation limits, exposed as ``app.state.run_limits``.
    """
    app_settings = settings if settings is not None else Settings.from_environment()
    limits = RunLimits(
        max_concurrent_runs=app_settings.max_concurrent_runs,
        requests_per_minute=app_settings.run_requests_per_minute,
        timeout_s=app_settings.run_timeout_s,
    )
    # Parse static map data once so requests never observe a partial layout.
    station_layouts = load_station_layouts()
    # A connection ID repeated across interchanges stops startup here, so a
    # request can never return the wrong station.
    connections = index_connections(station_layouts)
    simulation_runs = SimulationRunService(
        station_layouts, on_event=limits.check_deadline
    )
    sensitivity_analysis = SensitivityAnalysisService(simulation_runs)
    # Only comparisons use worker processes (#334); 0 workers keeps them here.
    run_pool = RunPool(app_settings.run_workers) if app_settings.run_workers else None

    @asynccontextmanager
    async def lifespan(_: FastAPI) -> AsyncIterator[None]:
        """Precompute sensitivity sweeps in the background when the API starts."""

        def precompute_sweeps() -> None:
            for connection_id in connections:
                try:
                    with limits.background_guard():
                        sensitivity_analysis.get_results(connection_id)
                except Exception:
                    log.exception(
                        "Failed to precompute sensitivity analysis for %s",
                        connection_id,
                    )

        worker = threading.Thread(
            target=precompute_sweeps,
            name="sensitivity-precomputation",
            daemon=True,
        )
        worker.start()
        try:
            yield
        finally:
            worker.join()
            if run_pool is not None:
                run_pool.shutdown()

    application = FastAPI(title="TransitSync API", lifespan=lifespan)
    application.state.run_limits = limits
    # Exposed so tests can stop the workers without running the lifespan
    application.state.run_pool = run_pool
    application.add_middleware(
        CORSMiddleware,
        allow_origins=app_settings.cors_origins,
        allow_methods=["GET", "POST"],
        allow_headers=["Content-Type"],
        # Lets the web app read how long to wait after a 429
        expose_headers=["Retry-After"],
    )
    _add_limit_handlers(application, limits)

    @application.get("/health", response_model=HealthResponse, tags=["health"])
    def health_check() -> HealthResponse:
        """Return the typed response indicating that the API is available."""
        return HealthResponse(status="ok")

    @application.get(
        "/station-layout/{interchange_id}",
        response_model=StationLayoutResponse,
        tags=["station layout"],
    )
    def station_layout(interchange_id: str) -> StationLayoutResponse:
        """Return map-ready platforms and transfer geometry for one interchange.

        Unknown IDs return HTTP 404 rather than falling back to another layout.
        """
        layout = station_layouts.get(interchange_id)
        if layout is None:
            raise HTTPException(
                status_code=404,
                detail=f"Unknown interchange: {interchange_id}",
            )
        return layout

    @application.get(
        "/connections",
        response_model=list[ConnectionSummary],
        tags=["connections"],
    )
    def connections_list() -> list[ConnectionSummary]:
        """Return every selectable connection with its metro line and interchange.

        Built from the same validated layout catalog `connection_data` serves,
        so the list and each connection's detail can never disagree (#76).
        """
        return list_connections(connections)

    @application.get(
        "/connections/{connection_id}",
        response_model=ConnectionDataResponse,
        tags=["connections"],
    )
    def connection_data(connection_id: str) -> ConnectionDataResponse:
        """Return one connection with its interchange's stations and platforms."""
        data = connections.get(connection_id)
        if data is None:
            raise HTTPException(
                status_code=404,
                detail=f"Unknown connection: {connection_id}",
            )
        return data

    _add_simulation_routes(application, simulation_runs, limits, run_pool)
    _add_sensitivity_route(application, sensitivity_analysis, limits)

    @application.get(
        "/scenario/presets",
        response_model=list[ScenarioPreset],
        tags=["scenario"],
    )
    def scenario_presets() -> list[ScenarioPreset]:
        """Return the time-of-day presets and the conditions each one sets."""
        return list_presets()

    @application.get("/parameters", tags=["parameters"])
    def get_parameters():
        """Return classification and source metadata for all simulation parameters."""
        return load_parameter_provenance()

    return application


def _add_simulation_routes(
    application: FastAPI,
    simulation_runs: SimulationRunService,
    limits: RunLimits,
    run_pool: RunPool | None = None,
) -> None:
    """Register the routes that run simulations through the shared run cache.

    Kept apart from ``create_app`` so that function stays under the complexity
    limit. Every route here maps an unknown connection to 404 and a simulator,
    file or value failure to a logged 500. Each POST route enters
    ``limits.guard`` once, so it can also return 429 (rate limit), 503 (every
    run slot taken) or 504 (over the time limit); see ``_add_limit_handlers``.
    ``run_pool``, when given, runs the two sides of a comparison in parallel.
    """

    def run_one(settings: SimulationRunRequest) -> SimulationRunResponse:
        """Run or reuse one scenario, mapping its failures to HTTP errors."""
        try:
            return simulation_runs.run(settings)
        except UnknownConnectionError as error:
            raise HTTPException(status_code=404, detail=str(error)) from error
        except (OSError, RunError, ValueError) as error:
            log.exception(
                "simulation run failed for connection %s", settings.connection_id
            )
            raise HTTPException(
                status_code=500, detail="Simulation run failed"
            ) from error

    @application.post(
        "/simulation/run",
        response_model=SimulationRunResponse,
        tags=["simulation"],
    )
    def run_simulation(
        request: Request, settings: SimulationRunRequest
    ) -> SimulationRunResponse:
        """Run one demo scenario and return map-ready playback data.

        Invalid settings return 422; missing connections return 404.
        """
        with limits.guard(_client_address(request)):
            return run_one(settings)

    @application.get(
        "/simulation/runs/{run_id}/results",
        tags=["simulation"],
        responses={
            404: {"description": "Run is unknown or has been evicted"},
            500: {"description": "Cached run results are incomplete or invalid"},
        },
    )
    def run_results(
        run_id: RunId,
        band: Annotated[
            str | None,
            Query(
                pattern=TIME_OF_DAY_BAND_PATTERN,
                description="Return only this service period in time_of_day_metrics.",
            ),
        ] = None,
    ) -> RunResultsResponse:
        """Read statistics and chart data using the ID returned by POST /simulation/run.

        Unknown or evicted runs return 404. Malformed identifiers return 422.
        """
        return _cached_results(simulation_runs, run_id).with_time_of_day_band(band)

    @application.post(
        "/simulation/passenger-comparison",
        tags=["simulation"],
        responses={500: {"description": "Passenger comparison failed"}},
    )
    def compare_passengers(
        request: Request, settings: SimulationRunRequest
    ) -> PassengerComparison:
        """Return cached outcomes for matched settings with and without control."""
        with limits.guard(_client_address(request)):
            # Same baseline builder as /simulation/comparison, so both endpoints
            # pair runs the same way and share one cached no-control run.
            baseline = run_one(no_holding_request(settings)).passenger_outcomes
            selected = baseline
            if settings.strategy != NO_HOLDING_STRATEGY:
                selected = run_one(settings).passenger_outcomes
        try:
            # Matched now, not when the response is serialized, so a bad pair
            # is logged and returned as a clear error (#240)
            matched = match_passengers(selected, baseline)
        except ValueError as error:
            log.exception(
                "passenger comparison runs are not a pair for connection %s",
                settings.connection_id,
            )
            raise HTTPException(
                status_code=500, detail="Passenger comparison failed"
            ) from error
        return PassengerComparison(matched_passengers=matched)

    @application.post(
        "/simulation/comparison",
        tags=["simulation"],
        responses={
            404: {"description": "Unknown connection"},
            500: {"description": "Simulation comparison failed"},
        },
    )
    def compare_runs(
        request: Request, settings: SimulationRunRequest
    ) -> SimulationComparisonResponse:
        """Run the same connection with and without holding (US-4.1).

        Both runs share the scenario's date and seed. Invalid settings return
        422, unknown connections 404 and simulator failures 500.
        """
        try:
            with limits.guard(_client_address(request)):
                # The deadline is read inside guard, so workers get what is left
                runner = (
                    run_pool.runner(limits.remaining_s())
                    if run_pool is not None
                    else None
                )
                return run_comparison(simulation_runs, settings, runner)
        except UnknownConnectionError as error:
            raise HTTPException(status_code=404, detail=str(error)) from error
        except (BrokenProcessPool, OSError, RunError, ValueError) as error:
            log.exception(
                "simulation comparison failed for connection %s",
                settings.connection_id,
            )
            raise HTTPException(
                status_code=500, detail="Simulation comparison failed"
            ) from error

    @application.post(
        "/simulation/replication-comparison",
        tags=["simulation"],
        responses={
            404: {"description": "Unknown connection"},
            500: {"description": "Simulation replication failed"},
        },
    )
    def compare_replications(
        request: Request, settings: ReplicationRequest
    ) -> ReplicationComparisonResponse:
        """Run R paired holding/no-holding replications (US-6.2, #438).

        Each replication's seed is spawned from one SeedSequence, built from
        the request's master_seed, so replication r of both sides shares its
        random scenario (Mathematical Foundations sections 9 and 10). Only
        each replication's summary is kept, never its event log. Invalid
        settings return 422, unknown connections 404 and simulator failures 500.
        """
        try:
            with limits.guard(_client_address(request)):
                return run_replications(
                    simulation_runs,
                    settings,
                    settings.replications,
                    confidence_level=settings.confidence_level,
                    detectable_difference_s=settings.detectable_difference_s,
                )
        except UnknownConnectionError as error:
            raise HTTPException(status_code=404, detail=str(error)) from error
        except (OSError, RunError, ValueError) as error:
            log.exception(
                "simulation replication failed for connection %s",
                settings.connection_id,
            )
            raise HTTPException(
                status_code=500, detail="Simulation replication failed"
            ) from error


def _add_sensitivity_route(
    application: FastAPI,
    sensitivity_analysis: SensitivityAnalysisService,
    limits: RunLimits,
) -> None:
    """Register the sensitivity analysis endpoint."""

    @application.get(
        "/simulation/sensitivity/{connection_id}",
        response_model=SensitivityAnalysisResponse,
        tags=["simulation"],
        responses={
            404: {
                "description": "Unknown connection or sensitivity results unavailable"
            },
            500: {"description": "Sensitivity analysis failed"},
        },
    )
    def sensitivity_results(
        request: Request,
        connection_id: str,
    ) -> SensitivityAnalysisResponse:
        """Return ranked low/default/high sensitivity results for one connection."""
        try:
            with limits.guard(_client_address(request)):
                return sensitivity_analysis.get_results(connection_id)
        except (UnknownConnectionError, SensitivityResultsUnavailableError) as error:
            raise HTTPException(status_code=404, detail=str(error)) from error
        except ValidationError as error:
            raise HTTPException(
                status_code=422, detail="Invalid connection ID"
            ) from error
        except (OSError, RunError, ValueError) as error:
            log.exception(
                "sensitivity analysis failed for connection %s", connection_id
            )
            raise HTTPException(
                status_code=500, detail="Sensitivity analysis failed"
            ) from error


app = create_app()
