# AI contribution: 50% or more AI-generated
"""Recommend a maximum hold from a max_hold_time sweep (US-12.1, #476)."""

import pytest
from fastapi.testclient import TestClient

from api import max_hold_recommendation
from api.main import create_app
from api.max_hold_recommendation import MaxHoldPoint, best_value, sweep_values

ROUTE = "/simulation/max-hold-recommendation"
SETTINGS = {
    "connection_id": "edouard_montpetit-rem-blue",
    "strategy": "connection_protection",
    "transfer_volume": 84,
}


def point(value_s, net_s):
    return MaxHoldPoint(
        max_hold_time_s=value_s,
        time_saved_s=max(net_s or 0.0, 0.0),
        time_lost_s=None if net_s is None else max(-net_s, 0.0),
        net_s=net_s,
    )


def test_sweep_covers_the_configured_range_in_its_steps():
    """5 to 90 s in 5 s steps (#366), so 18 values."""
    values = sweep_values()

    assert values[0] == 5 and values[-1] == 90
    assert len(values) == 18
    assert all(b - a == 5 for a, b in zip(values, values[1:], strict=False))


@pytest.mark.parametrize(
    ("nets", "expected"),
    [
        # Best net wins even when it is not the longest hold
        ([(5, 100.0), (30, 400.0), (60, 250.0)], 30),
        # A tie goes to the shorter hold
        ([(5, -10.0), (30, 400.0), (60, 400.0)], 30),
        # Not holding nets 0, so a sweep where every net is at or below 0
        # recommends nothing: no train held, or every hold loses time
        ([(5, 0.0), (30, 0.0)], None),
        ([(5, -10.0), (30, -50.0)], None),
        # An unknown time lost is skipped, not counted as zero
        ([(5, None), (30, 50.0)], 30),
        ([(5, None)], None),
    ],
)
def test_best_value_has_the_largest_net(nets, expected):
    assert best_value([point(value, net) for value, net in nets]) == expected


@pytest.fixture(scope="module")
def client() -> TestClient:
    return TestClient(create_app())


def test_route_matches_the_comparison_summary_for_each_value(client, monkeypatch):
    """Each point equals what /simulation/comparison reports for that value.

    Two values keep the test to three runs; the full sweep runs the same loop.
    """
    monkeypatch.setattr(max_hold_recommendation, "sweep_values", lambda: (5.0, 90.0))

    response = client.post(ROUTE, json=SETTINGS)

    assert response.status_code == 200
    body = response.json()
    assert [p["max_hold_time_s"] for p in body["points"]] == [5.0, 90.0]
    for found in body["points"]:
        compared = client.post(
            "/simulation/comparison",
            json={**SETTINGS, "max_hold_time": found["max_hold_time_s"]},
        ).json()["summary"]
        assert found["time_saved_s"] == pytest.approx(compared["time_saved_s"])
        assert found["time_lost_s"] == pytest.approx(compared["time_lost_s"])
        assert found["net_s"] == pytest.approx(
            compared["time_saved_s"] - compared["time_lost_s"]
        )
    assert body["recommended_s"] == best_value(
        [MaxHoldPoint.model_validate(p) for p in body["points"]]
    )


def test_a_full_day_sweep_is_over_the_hours_cap(client):
    """19 runs count as 10 pairs: 2 x 10 x 20.5 h = 410 h, refused before any run."""
    response = client.post(ROUTE, json={**SETTINGS, "run_length": "full_day"})

    assert response.status_code == 422
    assert "410 hours" in response.json()["detail"]


def test_coordinated_is_refused_before_any_run(client, monkeypatch):
    """Rolling horizon runs are too slow for 19 runs in one request."""

    def no_runs(*_args):
        raise AssertionError("no run may start")

    monkeypatch.setattr(max_hold_recommendation, "run_with_override", no_runs)
    response = client.post(ROUTE, json={**SETTINGS, "strategy": "rolling_horizon"})

    assert response.status_code == 422
    assert "Coordinated" in response.json()["detail"]


def test_an_unknown_connection_is_a_404(client):
    body = {**SETTINGS, "connection_id": "not-a-real-connection"}
    assert client.post(ROUTE, json=body).status_code == 404
