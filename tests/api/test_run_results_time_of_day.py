# AI contribution: 50% or more AI-generated
"""Exercise time-band results and filtering with sample multi-hour runs (#302)."""

from copy import deepcopy

import pytest
from fastapi.testclient import TestClient

import api.main as main
from api.main import create_app
from api.passenger_metrics import compute_passenger_metrics
from api.passenger_outcomes import PassengerOutcome
from api.simulation_run import SimulationRunService
from api.station_layout import load_station_layouts

FIRST_RUN = "a" * 64
SECOND_RUN = "b" * 64
RESULTS_PATH = f"/simulation/runs/{FIRST_RUN}/results"
BAND_KEY = "band"
METRICS_KEY = "time_of_day_metrics"


@pytest.fixture
def cached_runs(monkeypatch):
    """Cache the same relative trip times in two runs with different start clocks."""
    service = SimulationRunService(load_station_layouts())
    outcomes = [
        PassengerOutcome(
            passenger_id="first",
            connection_id="mcgill-rem-green",
            alighting_s=600,
            status="made",
            transfer_time_s=30,
            delay_s=0,
        ),
        PassengerOutcome(
            passenger_id="second",
            connection_id="mcgill-rem-green",
            alighting_s=7200,
            status="missed",
            transfer_time_s=90,
            delay_s=60,
        ),
    ]
    for run_id, start_clock_s in [(FIRST_RUN, 8 * 3600), (SECOND_RUN, 14 * 3600)]:
        service._cache[run_id] = {
            "run_id": run_id,
            "start_clock_s": start_clock_s,
            "duration_s": 10800,
            "passenger_outcomes": [outcome.model_dump() for outcome in outcomes],
            "passenger_metrics": compute_passenger_metrics(outcomes).model_dump(),
            "time_series": {
                "start_s": 0,
                "end_s": 10800,
                "bucket_s": 300,
                "buckets": [],
                "hold_events": [],
            },
            "run_settings": {"control": {"strategy": "no_control"}},
            "seed": 42,
            "replication_count": 1,
        }
    monkeypatch.setattr(main, "SimulationRunService", lambda *args, **kwargs: service)
    return TestClient(create_app()), service


@pytest.mark.parametrize(
    ("run_id", "expected"),
    [(FIRST_RUN, ["am", "midday"]), (SECOND_RUN, ["midday", "pm"])],
)
def test_results_return_every_band_using_the_selected_run_clock(
    cached_runs, run_id, expected
):
    """The same relative outcomes belong to different bands in the two cached runs."""
    client, _ = cached_runs
    response = client.get(f"/simulation/runs/{run_id}/results")
    assert response.status_code == 200
    payload = response.json()
    bands = payload[METRICS_KEY]
    assert payload["run_id"] == run_id
    assert [item[BAND_KEY] for item in bands] == [
        "early",
        "am",
        "midday",
        "pm",
        "evening",
        "late",
    ]
    populated = [
        item[BAND_KEY]
        for item in bands
        if item["passenger_metrics"]["total_affected_passengers"]
    ]
    assert populated == expected


@pytest.mark.parametrize(
    ("band", "expected_delay", "missed"), [("midday", 60, 1), ("evening", None, 0)]
)
def test_filter_returns_one_band_without_altering_other_results(
    cached_runs, band, expected_delay, missed
):
    """A valid filter also works for an empty band and leaves subsequent GETs intact."""
    client, service = cached_runs
    cached = deepcopy(service._cache[FIRST_RUN])
    unfiltered = client.get(RESULTS_PATH).json()
    response = client.get(RESULTS_PATH, params={BAND_KEY: band})
    assert response.status_code == 200
    payload = response.json()
    bands = payload.pop(METRICS_KEY)
    assert [item[BAND_KEY] for item in bands] == [band]
    assert bands[0]["passenger_metrics"]["average_passenger_delay_s"] == expected_delay
    assert bands[0]["passenger_metrics"]["missed_connections"] == missed
    assert payload == {
        key: value for key, value in unfiltered.items() if key != METRICS_KEY
    }
    assert client.get(RESULTS_PATH).json() == unfiltered
    assert service._cache[FIRST_RUN] == cached


@pytest.mark.parametrize("band", ["unknown", "", "am-extra"])
def test_invalid_band_returns_a_query_validation_error(cached_runs, band):
    """An invalid selector cannot be mistaken for an empty valid period."""
    client, _ = cached_runs
    response = client.get(RESULTS_PATH, params={BAND_KEY: band})
    assert response.status_code == 422
    assert response.json()["detail"][0]["loc"] == ["query", BAND_KEY]


def test_invalid_cached_alighting_timestamp_returns_controlled_error(cached_runs):
    """Malformed cached transfer times are handled by the usual results error path."""
    client, service = cached_runs
    service._cache[FIRST_RUN]["passenger_outcomes"][0]["alighting_s"] = -1
    response = client.get(RESULTS_PATH)
    assert response.status_code == 500
    assert response.json()["detail"] == "Cached run results are invalid"
