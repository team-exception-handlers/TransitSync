# AI contribution: 50% or more AI-generated
"""Test sensitivity configuration, sweep runner and API (#463, #464, #465).

The simulation service is replaced by a stub that records each request and
returns controlled passenger metrics, so the tests verify parameter
overrides, seed consistency, successful connection rate calculations,
result ranking, caching and concurrent requests without running full
simulations. Endpoint tests verify the response structure and error handling.
"""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from threading import Event, Lock
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from api.main import create_app
from api.sensitivity_analysis import (
    SensitivityAnalysisResponse,
    SensitivityAnalysisService,
    SensitivityConfigurationError,
    SensitivityParameterResult,
    SensitivityPoint,
    SensitivityResultsUnavailableError,
    _metric_point,
    load_sensitivity_parameters,
)
from api.simulation_run import SimulationRunRequest, UnknownConnectionError

DEFAULTS = {
    "transfer_volume": 60,
    "train_headway_s": None,
    "onboard_load": 300,
    "walking_mean_s": 120.0,
}


class FakeSimulationRuns:
    """Record uncached requests and return deterministic metric fixtures.

    The table of outcomes makes each parameter's effect different and keeps
    the service tests independent of a full timetable simulation.
    """

    def __init__(self) -> None:
        self.calls: list[SimulationRunRequest] = []
        self.lock = Lock()
        self.entered = Event()
        self.release = Event()
        self.block_first = False

    def run_without_cache(self, request: SimulationRunRequest) -> SimpleNamespace:
        """Capture the validated input and return its fixed passenger totals.

        The first call can pause to prove that a second caller joins its future.
        """
        with self.lock:
            self.calls.append(request)
            call_number = len(self.calls)
        if self.block_first and call_number == 1:
            self.entered.set()
            self.release.wait(timeout=5)

        changed = [
            name
            for name in ("transfer_volume", "onboard_load", "walking_mean_s")
            if getattr(request, name) is not None
        ]
        if not changed:
            successful, total = 60, 100
        else:
            # Every fixture has 100 affected passengers, so the rate is the
            # numerator as a percentage and the ranking effects are hand-checkable.
            parameter = changed[0]
            value = getattr(request, parameter)
            successful, total = {
                ("transfer_volume", 40): (50, 100),
                ("transfer_volume", 80): (90, 100),
                ("onboard_load", 200): (40, 100),
                ("onboard_load", 780): (80, 100),
                ("walking_mean_s", 110.0): (55, 100),
                ("walking_mean_s", 130.0): (65, 100),
            }[(parameter, value)]
        return SimpleNamespace(
            seed=42,
            run_settings={"parameters": DEFAULTS.copy()},
            passenger_metrics=SimpleNamespace(
                successful_connections=successful,
                total_affected_passengers=total,
            ),
        )


def test_configured_ranges_reuse_existing_provenance() -> None:
    """Keep ranges centralized while labels and source links stay in US-7.1.

    The exact source name assertion prevents silently relabelling a parameter.
    """
    parameters = load_sensitivity_parameters()

    assert [item.name for item in parameters] == [
        "transfer_volume",
        "onboard_load",
        "walking_mean_s",
    ]
    assert [item.classification for item in parameters] == [
        "assumed",
        "assumed",
        "assumed",
    ]
    assert parameters[0].source_name == (
        "Swept transfer group size M (Mathematical Foundations, section 2)"
    )


def test_sweep_changes_one_parameter_and_uses_the_default_seed() -> None:
    """Run one baseline plus two cases per parameter with common randomness.

    Every variant must carry only one override and the baseline's resolved seed.
    """
    runs = FakeSimulationRuns()
    service = SensitivityAnalysisService(runs)  # type: ignore[arg-type]

    response = service.get_results("mcgill-rem-green")

    assert len(runs.calls) == 7
    assert runs.calls[0].master_seed is None
    for request in runs.calls[1:]:
        assert request.master_seed == 42
        changed = [
            name
            for name in ("transfer_volume", "onboard_load", "walking_mean_s")
            if getattr(request, name) is not None
        ]
        assert len(changed) == 1
        assert request.strategy == "no_control"
        assert request.train_headway_s is None
    assert response.parameters[0].parameter == "transfer_volume"
    assert response.parameters[0].low.successful_connection_rate == 50
    assert response.parameters[0].default.successful_connection_rate == 60
    assert response.parameters[0].high.successful_connection_rate == 90


def test_results_are_ranked_by_absolute_low_to_high_change() -> None:
    """Order larger low-to-high changes first, keeping ties stable.

    The fixture deliberately gives the first two parameters equal effects.
    """
    runs = FakeSimulationRuns()
    service = SensitivityAnalysisService(runs)  # type: ignore[arg-type]

    response = service.get_results("mcgill-rem-green")

    assert [item.parameter for item in response.parameters] == [
        "transfer_volume",
        "onboard_load",
        "walking_mean_s",
    ]
    assert [item.effect for item in response.parameters] == pytest.approx([40, 40, 10])
    assert [item.rank for item in response.parameters] == [1, 2, 3]
    # The first two changes tie at 40 percentage points, so config order wins.
    assert response.parameters[0].parameter == "transfer_volume"


def test_results_are_cached_for_subsequent_requests() -> None:
    """Reuse a completed connection sweep without exposing its cached list.

    Mutating the first response must not corrupt what a later caller receives.
    """
    runs = FakeSimulationRuns()
    service = SensitivityAnalysisService(runs)  # type: ignore[arg-type]

    first = service.get_results("mcgill-rem-green")
    first.parameters.clear()
    second = service.get_results("mcgill-rem-green")

    assert len(runs.calls) == 7
    assert len(second.parameters) == 3
    # The copy returned on the cache hit is detached from the first response.
    assert second.parameters[0].parameter == "transfer_volume"


def test_concurrent_first_requests_share_one_sweep() -> None:
    """Deduplicate simultaneous first requests for the same connection.

    Both callers receive equal but detached response models from one sweep.
    """
    runs = FakeSimulationRuns()
    runs.block_first = True
    service = SensitivityAnalysisService(runs)  # type: ignore[arg-type]

    with ThreadPoolExecutor(max_workers=2) as executor:
        first = executor.submit(service.get_results, "mcgill-rem-green")
        assert runs.entered.wait(timeout=5)
        second = executor.submit(service.get_results, "mcgill-rem-green")
        runs.release.set()
        first_result = first.result(timeout=5)
        second_result = second.result(timeout=5)

    assert len(runs.calls) == 7
    assert first_result == second_result
    assert first_result is not second_result
    # Exactly one baseline plus six extremes proves the in-flight work was shared.


def test_zero_affected_passengers_produce_an_undefined_rate() -> None:
    """Avoid inventing a 0% rate when no passengers were affected.

    A null metric also makes the low-to-high effect undefined.
    """
    run = SimpleNamespace(
        passenger_metrics=SimpleNamespace(
            successful_connections=0,
            total_affected_passengers=0,
        )
    )

    point = _metric_point(run, 40)

    assert point.successful_connection_rate is None
    assert point.total_affected_passengers == 0
    # This is intentionally null so a chart cannot mistake no data for 0% success.


def test_default_must_be_strictly_inside_configured_range() -> None:
    """Reject configuration that does not bracket the actual scenario default.

    This catches drift when a committed scenario changes independently.
    """
    runs = FakeSimulationRuns()

    def run_with_invalid_default(
        _request: SimulationRunRequest,
    ) -> SimpleNamespace:
        return SimpleNamespace(
            seed=42,
            run_settings={"parameters": DEFAULTS | {"transfer_volume": 80}},
            passenger_metrics=SimpleNamespace(
                successful_connections=60,
                total_affected_passengers=100,
            ),
        )

    runs.run_without_cache = run_with_invalid_default  # type: ignore[method-assign]
    service = SensitivityAnalysisService(runs)  # type: ignore[arg-type]

    with pytest.raises(SensitivityConfigurationError, match="low < default < high"):
        service.get_results("mcgill-rem-green")


def test_endpoint_returns_sensitivity_response(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Expose the ranked low/default/high schema through the public GET route.

    The endpoint test isolates HTTP serialization from the simulator workload.
    """
    response = SensitivityAnalysisResponse(
        connection_id="mcgill-rem-green",
        parameters=[
            SensitivityParameterResult(
                rank=1,
                parameter="transfer_volume",
                unit="passengers per REM train",
                classification="assumed",
                source_name="Existing source",
                source_link="",
                low=SensitivityPoint(
                    parameter_value=40,
                    successful_connection_rate=50,
                    successful_connections=50,
                    total_affected_passengers=100,
                ),
                default=SensitivityPoint(
                    parameter_value=60,
                    successful_connection_rate=60,
                    successful_connections=60,
                    total_affected_passengers=100,
                ),
                high=SensitivityPoint(
                    parameter_value=80,
                    successful_connection_rate=90,
                    successful_connections=90,
                    total_affected_passengers=100,
                ),
                effect=40,
            )
        ],
    )
    monkeypatch.setattr(
        SensitivityAnalysisService, "get_results", lambda _self, _connection: response
    )
    client = TestClient(create_app())

    result = client.get("/simulation/sensitivity/mcgill-rem-green")

    assert result.status_code == 200
    assert result.json()["parameters"][0]["low"]["parameter_value"] == 40
    assert result.json()["parameters"][0]["high"]["successful_connection_rate"] == 90


def test_endpoint_returns_clear_not_found_for_unknown_connection(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Translate a missing connection into a useful HTTP 404 response."""

    def unknown_connection(_self: object, connection_id: str) -> None:
        raise UnknownConnectionError(f"Unknown connection: {connection_id}")

    monkeypatch.setattr(SensitivityAnalysisService, "get_results", unknown_connection)
    client = TestClient(create_app())

    response = client.get("/simulation/sensitivity/not-a-connection")

    assert response.status_code == 404
    assert response.json() == {"detail": "Unknown connection: not-a-connection"}


def test_empty_configuration_returns_clear_unavailable_error(tmp_path) -> None:
    """Treat an empty sweep config as unavailable data, not an empty chart."""
    config_path = tmp_path / "sensitivity_ranges.json"
    config_path.write_text('{"parameters": []}', encoding="utf-8")
    service = SensitivityAnalysisService(
        FakeSimulationRuns(),
        config_path=config_path,  # type: ignore[arg-type]
    )

    with pytest.raises(
        SensitivityResultsUnavailableError, match="No sensitivity parameters"
    ):
        service.get_results("mcgill-rem-green")


def test_failed_sweep_is_not_cached() -> None:
    """Allow a later request to retry after one case fails.

    A partial low/high set must never be returned as a complete sensitivity run.
    """
    runs = FakeSimulationRuns()
    service = SensitivityAnalysisService(runs)  # type: ignore[arg-type]
    original_run = runs.run_without_cache
    failure = RuntimeError("test failure")
    attempts = 0

    def fail_once(request: SimulationRunRequest):
        nonlocal attempts
        attempts += 1
        if attempts == 2:
            raise failure
        return original_run(request)

    runs.run_without_cache = fail_once  # type: ignore[method-assign]
    with pytest.raises(RuntimeError, match="test failure"):
        service.get_results("mcgill-rem-green")

    runs.run_without_cache = original_run  # type: ignore[method-assign]
    result = service.get_results("mcgill-rem-green")

    assert len(result.parameters) == 3
    assert attempts == 2
    # The failed attempt is not published; the retry completes all seven runs.


def test_endpoint_returns_clear_not_found_when_no_sweeps_exist(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Return a clear 404 when the server has no sweep configuration."""

    def unavailable(_self: object, _connection_id: str) -> None:
        raise SensitivityResultsUnavailableError(
            "No sensitivity results are configured"
        )

    monkeypatch.setattr(SensitivityAnalysisService, "get_results", unavailable)
    client = TestClient(create_app())

    response = client.get("/simulation/sensitivity/mcgill-rem-green")

    assert response.status_code == 404
    assert response.json() == {"detail": "No sensitivity results are configured"}


def test_endpoint_returns_422_for_invalid_connection_id() -> None:
    """Return 422 when the connection ID violates request validation."""
    client = TestClient(create_app())

    response = client.get(f"/simulation/sensitivity/{'a' * 300}")

    assert response.status_code == 422
    assert response.json() == {"detail": "Invalid connection ID"}


def test_startup_precomputes_sensitivity_for_every_connection(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Precompute every connection's sensitivity results during app startup."""
    precomputed: list[str] = []
    completed = Event()
    lock = Lock()

    def record_precomputation(_self: object, connection_id: str) -> None:
        with lock:
            precomputed.append(connection_id)
            if len(precomputed) == 3:
                completed.set()

    monkeypatch.setattr(
        SensitivityAnalysisService, "get_results", record_precomputation
    )

    with TestClient(create_app()) as client:
        response = client.get("/connections")
        assert response.status_code == 200
        expected_ids = {connection["id"] for connection in response.json()}

        assert completed.wait(timeout=5)

    assert set(precomputed) == expected_ids
    assert len(precomputed) == len(expected_ids)


def test_published_parameter_cannot_be_added_to_sweep(tmp_path) -> None:
    """Keep timetable-derived headway outside the assumed-input sensitivity set.

    The provenance classification comes from the existing US-7.1 JSON file.
    """
    config_path = tmp_path / "sensitivity_ranges.json"
    config_path.write_text(
        '{"parameters": [{"name": "train_headway_s", "low": 180, '
        '"high": 240, "unit": "seconds"}]}',
        encoding="utf-8",
    )

    with pytest.raises(SensitivityConfigurationError, match="published"):
        load_sensitivity_parameters(config_path)


def test_recomputed_sweeps_are_deterministic_for_the_same_seed() -> None:
    """Separate app instances reproduce the same result from the same seed.

    This checks the sweep orchestration rather than only its in-memory cache.
    """
    first_runs = FakeSimulationRuns()
    second_runs = FakeSimulationRuns()
    first_service = SensitivityAnalysisService(first_runs)  # type: ignore[arg-type]
    second_service = SensitivityAnalysisService(second_runs)  # type: ignore[arg-type]

    first = first_service.get_results("mcgill-rem-green")
    second = second_service.get_results("mcgill-rem-green")

    assert first == second


def test_sensitivity_cache_is_scoped_to_each_connection() -> None:
    """Keep independent result entries for every supported connection ID.

    A request for a second connection must not reuse the first connection's data.
    """
    runs = FakeSimulationRuns()
    service = SensitivityAnalysisService(runs)  # type: ignore[arg-type]

    mcgill = service.get_results("mcgill-rem-green")
    gare = service.get_results("gare_centrale_bonaventure-rem-orange")

    assert mcgill.connection_id == "mcgill-rem-green"
    assert gare.connection_id == "gare_centrale_bonaventure-rem-orange"
    assert len(runs.calls) == 14
