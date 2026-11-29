# AI contribution: 50% or more AI-generated
"""R paired holding/no-holding replications, common random numbers (US-6.2, #438)."""

import pytest
from fastapi.testclient import TestClient

from api.main import create_app
from api.simulation_replication import spawn_seeds

SETTINGS = {
    "connection_id": "edouard_montpetit-rem-blue",
    "strategy": "connection_protection",
    "transfer_volume": 84,
    "replications": 3,
}


@pytest.fixture(scope="module")
def client() -> TestClient:
    """Share one app, and so one run cache, across this module's tests."""
    return TestClient(create_app())


def test_spawn_seeds_is_deterministic_and_distinct():
    first = spawn_seeds(42, 5)
    second = spawn_seeds(42, 5)
    assert first == second
    assert len(set(first)) == len(first)


def test_spawn_seeds_rejects_bad_inputs():
    with pytest.raises(ValueError):
        spawn_seeds(-1, 3)
    with pytest.raises(ValueError):
        spawn_seeds(42, 0)


def test_replication_comparison_runs_r_paired_replications(client: TestClient):
    response = client.post("/simulation/replication-comparison", json=SETTINGS)
    assert response.status_code == 200
    body = response.json()
    assert len(body["summaries"]) == SETTINGS["replications"]
    assert body["statistics"]["replications"] == SETTINGS["replications"]
    seeds = [summary["seed"] for summary in body["summaries"]]
    assert len(set(seeds)) == len(seeds)
    for index, summary in enumerate(body["summaries"]):
        assert summary["replication"] == index


def test_replication_comparison_shares_seed_with_single_comparison(client: TestClient):
    """Replication 0 matches a plain /simulation/comparison run at the same seed."""
    replicated = client.post("/simulation/replication-comparison", json=SETTINGS).json()
    first_seed = replicated["summaries"][0]["seed"]
    single = client.post(
        "/simulation/comparison",
        json={
            **{k: v for k, v in SETTINGS.items() if k != "replications"},
            "master_seed": first_seed,
        },
    )
    assert single.status_code == 200
    single_body = single.json()
    # Same explicit seed, same connection and strategy: the two sides pair
    # the same way a direct comparison would (common random numbers, section 9).
    # (The comparison response reports the committed scenario file's own
    # seed, not a request override, so the seed itself is not re-checked here.)
    assert (
        single_body["passenger_split"] == replicated["summaries"][0]["passenger_split"]
    )


def test_replication_comparison_rejects_too_many_replications(client: TestClient):
    response = client.post(
        "/simulation/replication-comparison",
        json={**SETTINGS, "replications": 10_000},
    )
    assert response.status_code == 422


def test_replication_comparison_rejects_unknown_connection(client: TestClient):
    response = client.post(
        "/simulation/replication-comparison",
        json={**SETTINGS, "connection_id": "not-a-real-connection"},
    )
    assert response.status_code == 404
