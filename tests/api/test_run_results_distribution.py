# AI contribution: 50% or more AI-generated
"""Verify distribution serialization, cache isolation, and controlled API errors."""

from copy import deepcopy

import pytest
from fastapi.testclient import TestClient

import api.main as main
from api.main import create_app
from api.passenger_metrics import compute_passenger_metrics
from api.passenger_outcomes import PassengerOutcome
from api.simulation_run import SimulationRunService
from api.station_layout import load_station_layouts


@pytest.fixture
def cached_results(monkeypatch):
    """Provide two distinguishable cached runs without running the simulator.

    Each app receives this isolated service, so cache changes cannot leak
    between tests or affect any production data.
    """
    service = SimulationRunService(load_station_layouts())
    for run_id, duration in [("a" * 64, 60), ("b" * 64, 660)]:
        passengers = [
            PassengerOutcome(
                passenger_id="observed",
                connection_id="mcgill-rem-green",
                alighting_s=0,
                boarding_s=duration,
                transfer_time_s=duration,
                status="made",
            ),
            PassengerOutcome(
                passenger_id="waiting",
                connection_id="mcgill-rem-green",
                alighting_s=30,
            ),
        ]
        service._cache[run_id] = {
            "run_id": run_id,
            "start_clock_s": 25200,
            "duration_s": 3600,
            "passenger_outcomes": [item.model_dump() for item in passengers],
            "passenger_metrics": compute_passenger_metrics(passengers).model_dump(),
            "time_series": {
                "start_s": 0,
                "end_s": 3600,
                "bucket_s": 300,
                "buckets": [],
                "hold_events": [],
            },
            "run_settings": {
                "parameters": {},
                "control": {"strategy": "no_control"},
            },
            "seed": 42,
            "replication_count": 1,
        }
    monkeypatch.setattr(
        main,
        "SimulationRunService",
        lambda layouts, *, on_event=None: service,
        )
    return TestClient(create_app()), service


@pytest.mark.parametrize(
    ("run_id", "duration", "overflow"),
    [("a" * 64, 60, 0), ("b" * 64, 660, 1)],
)
def test_results_use_only_requested_cached_outcomes(
    cached_results, run_id, duration, overflow
):
    """Different run IDs must produce their own distribution without rerunning."""
    client, service = cached_results
    before = deepcopy(service._cache[run_id])
    response = client.get(f"/simulation/runs/{run_id}/results")
    assert response.status_code == 200
    payload = response.json()
    distribution = payload["connection_time_distribution"]
    assert payload["run_id"] == run_id
    assert payload["passenger_outcomes"] == before["passenger_outcomes"]
    assert distribution["observed_count"] == 1
    assert distribution["incomplete_count"] == 1
    assert distribution["overflow_count"] == overflow
    assert distribution["median_s"] == duration
    assert distribution["p95_s"] == duration
    assert sum(item["count"] for item in distribution["bins"]) == 1 - overflow
    assert service._cache[run_id] == before


@pytest.mark.parametrize("value", [-1, float("nan"), float("inf"), -float("inf")])
def test_invalid_cached_duration_returns_controlled_error(cached_results, value):
    """Validation must fail before non-finite values reach JSON serialization."""
    client, service = cached_results
    run_id = "a" * 64
    service._cache[run_id]["passenger_outcomes"][0]["transfer_time_s"] = value
    response = client.get(f"/simulation/runs/{run_id}/results")
    assert response.status_code == 500
    assert response.json()["detail"] == "Cached run results are invalid"
