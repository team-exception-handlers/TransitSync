# AI contribution: 50% or more AI-generated
"""Run one-at-a-time parameter sensitivity analysis for each connection (#463, #464).

The sensitivity service runs a default simulation and low/high variations
for each configured parameter, changing one parameter at a time while keeping
the same random seed. Results use the successful connection rate, include
the parameter's existing US-7.1 classification and source, and are ranked
by their low-to-high effect. Results are generated on the first request
and cached in memory for subsequent requests.
"""

from __future__ import annotations

import json
import math
from collections.abc import Mapping
from concurrent.futures import Future
from dataclasses import dataclass
from pathlib import Path
from threading import RLock
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

from api.simulation_run import SimulationRunRequest, SimulationRunService
from api.station_view import SimulationRunResponse
from simulator.parameter_provenance import (
    ParameterProvenanceEntry,
    load_parameter_provenance,
)
from simulator.scenario_parameters import PARAMETER_FIELDS, PARAMETER_RANGES

CONFIG_PATH = Path(__file__).resolve().parents[1] / "config" / "sensitivity_ranges.json"


class SensitivityConfigurationError(ValueError):
    """The configured sensitivity ranges are missing or invalid."""


class SensitivityResultsUnavailableError(ValueError):
    """No configured sensitivity results can be returned for the connection."""


@dataclass(frozen=True, slots=True)
class SensitivityParameter:
    """One configured sweep, with provenance reused from US-7.1."""

    name: str
    low: int | float
    high: int | float
    unit: str
    classification: Literal["measured", "estimated", "published", "assumed"]
    source_name: str
    source_link: str


class SensitivityPoint(BaseModel):
    """One parameter value and its successful-connection metric."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    parameter_value: int | float
    successful_connection_rate: float | None = Field(ge=0, le=100)
    successful_connections: int = Field(ge=0)
    total_affected_passengers: int = Field(ge=0)


class SensitivityParameterResult(BaseModel):
    """Ranked low/default/high results and the parameter's confidence source."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    rank: int = Field(ge=1)
    parameter: str
    unit: str
    classification: Literal["measured", "estimated", "published", "assumed"]
    source_name: str
    source_link: str
    low: SensitivityPoint
    default: SensitivityPoint
    high: SensitivityPoint
    effect: float | None = Field(
        ge=0,
        description=(
            "Absolute low-to-high change in successful connection rate, "
            "in percentage points"
        ),
    )


class SensitivityAnalysisResponse(BaseModel):
    """Sensitivity results for one connection, ordered by low-to-high effect."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    connection_id: str
    metric: Literal["successful_connection_rate"] = "successful_connection_rate"
    metric_unit: Literal["percent"] = "percent"
    parameters: list[SensitivityParameterResult]


def load_sensitivity_parameters(
    filepath: Path | str = CONFIG_PATH,
) -> tuple[SensitivityParameter, ...]:
    """Load low/high values and join their existing US-7.1 provenance.

    Parameter values must respect the shared simulator bounds and increments.
    Published inputs are not swept because they are not assumptions to vary.
    """
    path = Path(filepath)
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, UnicodeError, json.JSONDecodeError) as error:
        raise SensitivityConfigurationError(
            f"Could not load sensitivity configuration: {path.name}"
        ) from error
    if not isinstance(raw, dict) or not isinstance(raw.get("parameters"), list):
        raise SensitivityConfigurationError(
            "sensitivity configuration must contain a parameters list"
        )

    # Keep the sweep bounds here, but never copy the confidence source into a
    # second file: US-7.1 remains the authority for labels and citations.
    # This also means a provenance edit appears in sensitivity output without
    # needing a matching update to this feature's configuration.
    # The configured units remain explicit because these parameters use
    # different scales and should not be compared by raw input magnitude.
    # They are kept with the results so consumers do not need config access.
    # This keeps the endpoint self-contained for later consumers such as US-7.3.
    provenance = load_parameter_provenance()
    parameters = tuple(
        _configured_parameter(item, provenance) for item in raw["parameters"]
    )
    names = [parameter.name for parameter in parameters]
    if len(names) != len(set(names)):
        raise SensitivityConfigurationError(
            "sensitivity parameters must not be duplicated"
        )
    return parameters


def _configured_parameter(
    item: object, provenance: Mapping[str, ParameterProvenanceEntry]
) -> SensitivityParameter:
    """Validate one config entry and attach its authoritative provenance."""
    if not isinstance(item, dict):
        raise SensitivityConfigurationError(
            "each sensitivity parameter must be an object"
        )
    name = item.get("name")
    low = item.get("low")
    high = item.get("high")
    unit = item.get("unit")
    if not isinstance(name, str) or name not in PARAMETER_FIELDS:
        raise SensitivityConfigurationError("sensitivity parameter name is unknown")
    if isinstance(low, bool) or not isinstance(low, int | float):
        raise SensitivityConfigurationError(f"{name}.low must be numeric")
    if isinstance(high, bool) or not isinstance(high, int | float):
        raise SensitivityConfigurationError(f"{name}.high must be numeric")
    if not math.isfinite(low) or not math.isfinite(high) or low >= high:
        raise SensitivityConfigurationError(f"{name} requires finite low < high values")
    if not isinstance(unit, str) or not unit.strip():
        raise SensitivityConfigurationError(f"{name}.unit must be a non-empty string")
    # The same bounds validate interactive run settings, so sweep values cannot
    # drift outside values accepted by the ordinary simulation endpoint.
    bounds = PARAMETER_RANGES[name]
    if not bounds.contains(float(low)) or not bounds.contains(float(high)):
        raise SensitivityConfigurationError(
            f"{name} low/high values must follow the shared parameter range"
        )

    source = provenance.get(name)
    if source is None:
        raise SensitivityConfigurationError(
            f"{name} is missing its US-7.1 provenance entry"
        )
    classification = source.classification
    if classification == "published":
        raise SensitivityConfigurationError(f"{name} is published and cannot be swept")
    return SensitivityParameter(
        name=name,
        low=low,
        high=high,
        unit=unit,
        classification=classification,
        source_name=source.source_name,
        source_link=source.source_link,
    )


def _metric_point(
    run: SimulationRunResponse, parameter_value: int | float
) -> SensitivityPoint:
    """Calculate the percentage of affected passengers who made the connection."""
    metrics = run.passenger_metrics
    total = metrics.total_affected_passengers
    successful = metrics.successful_connections
    # A zero denominator means the rate is undefined, not a successful 0% result.
    rate = None if total == 0 else successful / total * 100.0
    return SensitivityPoint(
        parameter_value=parameter_value,
        successful_connection_rate=rate,
        successful_connections=successful,
        total_affected_passengers=total,
    )


class SensitivityAnalysisService:
    """Run and cache one deterministic sensitivity sweep per connection.

    The cache and in-flight futures belong to this app-scoped service. A process
    restart clears them; a failed sweep is never cached as a complete result.
    """

    def __init__(
        self,
        simulation_runs: SimulationRunService,
        *,
        config_path: Path | str = CONFIG_PATH,
    ) -> None:
        self._simulation_runs = simulation_runs
        self._parameters = load_sensitivity_parameters(config_path)
        self._cache: dict[str, dict[str, object]] = {}
        self._in_flight: dict[str, Future[SensitivityAnalysisResponse]] = {}
        self._lock = RLock()

    def get_results(self, connection_id: str) -> SensitivityAnalysisResponse:
        """Return cached results or generate the connection's first sweep.

        Concurrent first requests share the same work. Unknown connections and
        unavailable configuration are surfaced to the API for a clear 404.
        """
        # An empty config is a valid deployment state, but the endpoint must
        # report that no chart data exists instead of returning an empty success.
        if not self._parameters:
            raise SensitivityResultsUnavailableError(
                "No sensitivity parameters are configured"
            )
        with self._lock:
            cached = self._cache.get(connection_id)
            if cached is not None:
                return SensitivityAnalysisResponse.model_validate(cached)
            # The first caller owns the sweep; matching callers wait on its
            # future, while different connection IDs can run independently.
            future = self._in_flight.get(connection_id)
            is_owner = future is None
            if future is None:
                future = Future()
                self._in_flight[connection_id] = future

        if not is_owner:
            return future.result().model_copy(deep=True)
        try:
            response = self._run_sweep(connection_id)
        except BaseException as error:
            # Clear the flight before waking waiters so a later request can retry.
            with self._lock:
                self._in_flight.pop(connection_id, None)
            future.set_exception(error)
            raise

        with self._lock:
            # Store a detached JSON snapshot so one caller cannot mutate the cache.
            self._cache[connection_id] = response.model_dump(mode="json")
            self._in_flight.pop(connection_id, None)
        future.set_result(response)
        return response.model_copy(deep=True)

    def _run_sweep(self, connection_id: str) -> SensitivityAnalysisResponse:
        """Run one baseline and the low/high cases, changing one input at a time."""
        # One baseline supplies the default point for all parameters and the
        # exact seed that every low/high case must reuse.
        baseline_request = SimulationRunRequest(connection_id=connection_id)
        baseline = self._simulation_runs.run_without_cache(baseline_request)
        baseline_parameters = baseline.run_settings.get("parameters")
        if not isinstance(baseline_parameters, Mapping):
            raise ValueError("Default simulation did not expose its parameter values")

        results = [
            self._run_parameter_sweep(
                baseline_request, baseline, baseline_parameters, item
            )
            for item in self._parameters
        ]
        # The parent story ranks by the absolute low-to-high change in the metric.
        # Python's stable sort preserves configuration order for equal effects.
        results.sort(key=_ranking_key)
        ranked = [
            result.model_copy(update={"rank": index})
            for index, result in enumerate(results, start=1)
        ]
        return SensitivityAnalysisResponse(
            connection_id=connection_id,
            parameters=ranked,
        )

    def _run_parameter_sweep(
        self,
        baseline_request: SimulationRunRequest,
        baseline: SimulationRunResponse,
        defaults: Mapping[str, object],
        parameter: SensitivityParameter,
    ) -> SensitivityParameterResult:
        """Run low/high values and retain the shared default result."""
        default_value = defaults.get(parameter.name)
        if isinstance(default_value, bool) or not isinstance(
            default_value, int | float
        ):
            raise ValueError(f"Default value for {parameter.name} is unavailable")
        # Check against the resolved scenario, not a copied default constant:
        # scenario files remain the source of truth for each connection.
        if not parameter.low < default_value < parameter.high:
            raise SensitivityConfigurationError(
                f"{parameter.name} must satisfy low < default < high; "
                f"default is {default_value}"
            )

        # Only the named field is overridden; all other settings stay at the
        # default request values, and both cases receive the baseline's seed.
        low_run = run_with_override(
            self._simulation_runs,
            baseline_request,
            parameter.name,
            parameter.low,
            baseline.seed,
        )
        high_run = run_with_override(
            self._simulation_runs,
            baseline_request,
            parameter.name,
            parameter.high,
            baseline.seed,
        )
        # Keep counts alongside the rate so US-7.3 can calculate ranges and
        # explain the underlying sample sizes without rerunning the simulator.
        low = _metric_point(low_run, parameter.low)
        default = _metric_point(baseline, default_value)
        high = _metric_point(high_run, parameter.high)
        effect = _absolute_change(
            low.successful_connection_rate, high.successful_connection_rate
        )
        return SensitivityParameterResult(
            rank=1,
            parameter=parameter.name,
            unit=parameter.unit,
            classification=parameter.classification,
            source_name=parameter.source_name,
            source_link=parameter.source_link,
            low=low,
            default=default,
            high=high,
            effect=effect,
        )


def run_with_override(
    simulation_runs: SimulationRunService,
    baseline_request: SimulationRunRequest,
    parameter_name: str,
    parameter_value: int | float,
    seed: int,
) -> SimulationRunResponse:
    """Run a validated request with exactly one parameter override.

    Shared with the maximum hold recommendation (#476), which sweeps one
    parameter the same way.
    """
    # Excluding unset defaults avoids marking optional None fields as
    # explicitly supplied (the request validator rejects some such fields).
    values = baseline_request.model_dump(exclude_unset=True)
    values[parameter_name] = parameter_value
    values["master_seed"] = seed
    request = SimulationRunRequest.model_validate(values)
    return simulation_runs.run_without_cache(request)


def _absolute_change(low: float | None, high: float | None) -> float | None:
    """Return the absolute percentage-point change, or None if undefined."""
    if low is None or high is None:
        return None
    return abs(high - low)


def _ranking_key(result: SensitivityParameterResult) -> tuple[bool, float]:
    """Sort defined effects first, largest to smallest, preserving ties."""
    # Undefined effects sort last; a real 0.0 effect remains a defined result.
    return (result.effect is None, -(result.effect or 0.0))
