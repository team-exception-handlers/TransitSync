# AI contribution: 50% or more AI-generated
"""The paired comparison route and what both replication routes share (#280)."""

import pytest
from fastapi.testclient import TestClient

from api import simulation_run
from api.main import create_app
from api.simulation_comparison import NO_HOLDING_STRATEGY

SETTINGS = {
    "connection_id": "edouard_montpetit-rem-blue",
    "strategy": "connection_protection",
    "transfer_volume": 84,
    "replications": 2,
}
ROUTES = ["/simulation/replication-comparison", "/simulation/paired-comparison"]


@pytest.fixture(scope="module")
def client() -> TestClient:
    return TestClient(create_app())


@pytest.fixture(scope="module")
def paired(client: TestClient):
    """One paired comparison response, shared because each one runs 4 runs."""
    response = client.post("/simulation/paired-comparison", json=SETTINGS)
    assert response.status_code == 200
    return response


def test_paired_comparison_reports_both_strategies(paired):
    body = paired.json()
    holding, no_holding = body["holding"], body["no_holding"]

    assert body["metric"] == "time_to_depart_s"
    assert (holding["strategy"], no_holding["strategy"]) == (
        SETTINGS["strategy"],
        NO_HOLDING_STRATEGY,
    )
    assert holding["replications_used"] == no_holding["replications_used"] == 2
    # Two replications give every overall mean an interval around it
    for result in (holding, no_holding):
        lower, upper = result["confidence_interval_s"]
        assert lower <= result["mean_s"] <= upper
    # A one-hour run has at most twelve 5-minute buckets, in time order
    starts = [bucket["start_s"] for bucket in holding["buckets"]]
    assert starts == sorted(starts)
    assert set(starts) <= set(range(0, 3600, 300))
    assert body["start_clock_s"] > 0


def test_paired_comparison_extends_the_replication_comparison(client, paired):
    """Same request, same summaries and D_bar statistics as the older route."""
    replicated = client.post("/simulation/replication-comparison", json=SETTINGS)

    assert replicated.status_code == 200
    body = paired.json()
    assert {key: body[key] for key in replicated.json()} == replicated.json()


def test_paired_comparison_means_differ_by_d_bar(paired):
    # Means over 2 replications of up to 3600 s round by about 1e-12 s
    body = paired.json()
    difference = body["holding"]["mean_s"] - body["no_holding"]["mean_s"]
    assert difference == pytest.approx(
        body["statistics"]["mean_difference_s"], abs=1e-6
    )


def test_bucket_counts_add_up_to_the_passenger_split(paired):
    """Each passenger cut short is in one bucket, and in the split (#545)."""
    body = paired.json()
    splits = [summary["passenger_split"] for summary in body["summaries"]]
    holding, no_holding = body["holding"]["buckets"], body["no_holding"]["buckets"]
    left_out = sum(bucket["left_out_passengers"] for bucket in holding)

    # This run has passengers who never left, so the totals are not just zeros
    assert left_out > 0
    # Nobody is missing from a run here, so not_compared is only those left out
    assert left_out == sum(split["not_compared"] for split in splits)
    assert sum(
        bucket["capped_passengers"] for bucket in [*holding, *no_holding]
    ) == sum(split["left_in_one_run"] for split in splits)
    # Everyone is in one bucket, and in one group of the split
    groups = ("better_off", "worse_off", "unaffected", "not_compared")
    assert sum(bucket["passengers"] for bucket in holding) == sum(
        split[group] for split in splits for group in groups
    )


def test_paired_comparison_ranges_the_summary_board_numbers(paired):
    """Each range covers both replications and holds its own mean (#476)."""
    ranges = paired.json()["summary_ranges"]

    assert ranges["connections_gained"]["replications_used"] == 2
    assert ranges["time_saved_s"]["replications_used"] == 2
    for name in ("connections_gained", "time_saved_s", "time_lost_s"):
        found = ranges[name]
        if found["confidence_interval"] is not None:
            low, high = found["confidence_interval"]
            assert low <= found["mean"] <= high


def test_paired_comparison_is_byte_identical_for_the_same_request(client, paired):
    again = client.post("/simulation/paired-comparison", json=SETTINGS)

    assert again.content == paired.content


@pytest.mark.parametrize("route", ROUTES)
def test_a_full_day_with_three_replications_is_over_the_hours_cap(client, route):
    """2 x 3 x 20.5 h = 123 h, over the 100 h cap, refused before any run."""
    response = client.post(
        route, json={**SETTINGS, "replications": 3, "run_length": "full_day"}
    )

    assert response.status_code == 422
    assert "123 hours" in response.json()["detail"]


@pytest.mark.parametrize("route", ROUTES)
@pytest.mark.parametrize(
    "change",
    [{"replications": 0}, {"replications": 51}, {"confidence_level": 0.5}],
)
def test_replication_routes_reject_invalid_settings(client, route, change):
    assert client.post(route, json={**SETTINGS, **change}).status_code == 422


@pytest.mark.parametrize("route", ROUTES)
def test_replication_routes_reject_an_unknown_connection(client, route):
    body = {**SETTINGS, "connection_id": "not-a-real-connection"}
    assert client.post(route, json=body).status_code == 404


def test_paired_comparison_reports_a_mixed_up_pair_as_a_500(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
):
    """A no-holding run back from the wrong seed fails the request, logged."""
    run_without_cache = simulation_run.SimulationRunService.run_without_cache

    def wrong_seed_without_holding(service, request):
        response = run_without_cache(service, request)
        if request.strategy == NO_HOLDING_STRATEGY:
            return response.model_copy(update={"seed": response.seed + 1})
        return response

    monkeypatch.setattr(
        simulation_run.SimulationRunService,
        "run_without_cache",
        wrong_seed_without_holding,
    )
    response = TestClient(create_app()).post(
        "/simulation/paired-comparison", json={**SETTINGS, "replications": 1}
    )

    assert response.status_code == 500
    assert "seeds" in caplog.text
