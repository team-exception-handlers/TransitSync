# AI contribution: 50% or more AI-generated
"""R paired holding/no-holding replications, common random numbers (US-6.2, #438)."""

import hashlib

import pytest
from fastapi.testclient import TestClient

from api import simulation_run
from api.main import create_app
from api.simulation_replication import (
    MAX_REPLICATIONS,
    replication_statistics,
    spawn_seeds,
)
from api.simulation_run import SimulationRunRequest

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
    assert (
        single_body["passenger_split"] == replicated["summaries"][0]["passenger_split"]
    )
    # The comparison reports the seed it ran at, not the scenario file's own
    assert single_body["master_seed"] == first_seed


def test_replications_do_not_evict_cached_runs(monkeypatch: pytest.MonkeyPatch):
    """Replication runs skip the shared cache, so an open run keeps its results.

    With a one-entry cache, caching either replication run would evict the
    user's run and its results route would return 404.
    """
    monkeypatch.setattr(simulation_run, "MAX_CACHED_RUNS", 1)
    client = TestClient(create_app())
    run_settings = {k: v for k, v in SETTINGS.items() if k != "replications"}
    run_id = client.post("/simulation/run", json=run_settings).json()["run_id"]

    response = client.post(
        "/simulation/replication-comparison", json={**SETTINGS, "replications": 1}
    )

    assert response.status_code == 200
    assert client.get(f"/simulation/runs/{run_id}/results").status_code == 200


@pytest.mark.parametrize(
    ("differences", "mean", "std", "error", "interval"),
    [
        # mean 20, s = sqrt((100 + 0 + 100) / 2) = 10, SE = 10 / sqrt(3)
        # = 5.7735, t(0.975, 2) = 4.3027, half-width = 24.8414
        ([10.0, 20.0, 30.0], 20.0, 10.0, 5.7735, (-4.8414, 44.8414)),
        # mean 15, s = sqrt((25 + 25) / 1) = 7.0711, SE = 5,
        # t(0.975, 1) = 12.7062, half-width = 63.531
        ([10.0, 20.0], 15.0, 7.0711, 5.0, (-48.531, 78.531)),
    ],
)
def test_replication_statistics_match_hand_calculation(
    differences: list[float],
    mean: float,
    std: float,
    error: float,
    interval: tuple[float, float],
):
    """Section 10 by hand: sample SD (n - 1) and the exact t critical value."""
    stats = replication_statistics(differences)

    assert stats.replications == len(differences)
    assert stats.mean_difference_s == pytest.approx(mean)
    assert stats.sample_std_s == pytest.approx(std, abs=1e-4)
    assert stats.standard_error_s == pytest.approx(error, abs=1e-4)
    assert stats.confidence_interval_s == pytest.approx(interval, abs=1e-3)
    assert stats.confidence_level == pytest.approx(0.95)


def test_replication_statistics_skip_unmatched_replications():
    """A replication with no matched passenger counts but adds no D_r value."""
    stats = replication_statistics([None, 40.0])

    assert stats.replications == 2
    assert stats.mean_difference_s == pytest.approx(40.0)
    assert stats.sample_std_s is None
    assert stats.confidence_interval_s is None


def test_replication_statistics_cover_the_replication_cap():
    """The t table reaches df = MAX_REPLICATIONS - 1 = 49 (t = 2.0096).

    0 to 49: mean 24.5, s = sqrt(50 * 51 / 12) = 14.5774, SE = 2.0616,
    half-width = 2.0096 * 2.0616 = 4.1430.
    """
    stats = replication_statistics([float(d) for d in range(MAX_REPLICATIONS)])

    assert stats.confidence_interval_s == pytest.approx((20.357, 28.643), abs=1e-3)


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


def test_master_seed_changes_the_run_id_only_when_set():
    """An unset seed keeps the old run ID; each override gets its own cache entry."""
    plain = SimulationRunRequest(connection_id="mcgill-rem-green")
    seeded = SimulationRunRequest(connection_id="mcgill-rem-green", master_seed=7)
    other = SimulationRunRequest(connection_id="mcgill-rem-green", master_seed=8)

    unset_json = plain.model_dump_json(exclude={"master_seed"}).encode("utf-8")
    assert plain.run_id == hashlib.sha256(unset_json).hexdigest()
    assert len({plain.run_id, seeded.run_id, other.run_id}) == 3
