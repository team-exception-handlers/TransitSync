# AI contribution: 50% or more AI-generated
"""R paired holding/no-holding replications, common random numbers (US-6.2, #438)."""

import math

import pytest
from fastapi.testclient import TestClient

from api.main import create_app
from api.simulation_replication import required_replications, spawn_seeds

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


def test_replication_comparison_statistics_match_section_10_formula(
    client: TestClient,
):
    """Mean, sample std and CI follow section 10's direct hand computation."""
    response = client.post("/simulation/replication-comparison", json=SETTINGS)
    assert response.status_code == 200
    stats = response.json()["statistics"]
    differences = [
        summary["mean_difference_s"]
        for summary in response.json()["summaries"]
        if summary["mean_difference_s"] is not None
    ]
    n = len(differences)
    mean = sum(differences) / n
    sample_variance = sum((d - mean) ** 2 for d in differences) / (n - 1)
    sample_std = sample_variance**0.5
    standard_error = sample_std / n**0.5
    assert stats["mean_difference_s"] == pytest.approx(mean)
    assert stats["sample_std_s"] == pytest.approx(sample_std)
    assert stats["standard_error_s"] == pytest.approx(standard_error)
    low, high = stats["confidence_interval_s"]
    assert low < mean < high
    half_width = (high - low) / 2
    # The CI half-width is a t critical value times the standard error; for
    # n - 1 = 2 degrees of freedom the two-sided 95% critical value is well
    # above the normal's 1.96, so this bounds it without duplicating
    # _t_critical's own Cornish-Fisher expansion.
    assert half_width > 1.96 * standard_error


def test_replication_comparison_default_confidence_level_is_95_percent(
    client: TestClient,
):
    response = client.post("/simulation/replication-comparison", json=SETTINGS)
    assert response.json()["statistics"]["confidence_level"] == pytest.approx(0.95)


def test_replication_comparison_accepts_custom_confidence_level(client: TestClient):
    """A narrower confidence level yields a narrower confidence interval."""
    narrow = client.post(
        "/simulation/replication-comparison",
        json={**SETTINGS, "confidence_level": 0.5},
    ).json()
    wide = client.post(
        "/simulation/replication-comparison",
        json={**SETTINGS, "confidence_level": 0.99},
    ).json()
    assert narrow["statistics"]["confidence_level"] == pytest.approx(0.5)
    assert wide["statistics"]["confidence_level"] == pytest.approx(0.99)
    narrow_low, narrow_high = narrow["statistics"]["confidence_interval_s"]
    wide_low, wide_high = wide["statistics"]["confidence_interval_s"]
    assert (narrow_high - narrow_low) < (wide_high - wide_low)


def test_replication_comparison_rejects_out_of_range_confidence_level(
    client: TestClient,
):
    for bad_value in (0, 1, -0.1, 1.5):
        response = client.post(
            "/simulation/replication-comparison",
            json={**SETTINGS, "confidence_level": bad_value},
        )
        assert response.status_code == 422


def test_required_replications_matches_section_10_formula():
    """R = ceil(((z_alpha/2 + z_power) * sigma_d / delta) ** 2), hand-computed."""
    from statistics import NormalDist

    sigma_d, delta, alpha, power = 2.3449182172570997, 2.0, 0.05, 0.8
    nd = NormalDist()
    expected = math.ceil(
        ((nd.inv_cdf(1 - alpha / 2) + nd.inv_cdf(power)) * sigma_d / delta) ** 2
    )
    assert required_replications(sigma_d, delta, alpha=alpha, power=power) == expected
    assert expected == 11


def test_required_replications_uses_standard_defaults():
    """Default alpha=0.05, power=0.8 match explicit values."""
    assert required_replications(2.3449182172570997, 2.0) == required_replications(
        2.3449182172570997, 2.0, alpha=0.05, power=0.8
    )


def test_required_replications_rejects_bad_inputs():
    with pytest.raises(ValueError):
        required_replications(0, 2.0)
    with pytest.raises(ValueError):
        required_replications(2.0, 0)
    with pytest.raises(ValueError):
        required_replications(2.0, 2.0, alpha=0)
    with pytest.raises(ValueError):
        required_replications(2.0, 2.0, power=1)
