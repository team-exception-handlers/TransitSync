# AI contribution: 50% or more AI-generated
"""R paired holding/no-holding replications, common random numbers (US-6.2, #438)."""

import hashlib
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient
from hypothesis import given
from hypothesis import strategies as st

from api import simulation_run
from api.main import create_app
from api.passenger_outcomes import PassengerOutcome
from api.simulation_comparison import NO_HOLDING_STRATEGY
from api.simulation_replication import (
    CONFIDENCE_LEVELS,
    MAX_REPLICATIONS,
    check_pair,
    interval_statistics,
    replication_statistics,
    required_replications,
    run_replication_pairs,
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
    # One measure on both Compare tabs: this run's means are replication 0's
    first = replicated["summaries"][0]
    assert single_body["time_to_depart"] == {
        "holding_mean_s": first["holding_mean_s"],
        "no_holding_mean_s": first["no_holding_mean_s"],
    }
    # The comparison reports the seed it ran at, not the scenario file's own
    assert single_body["master_seed"] == first_seed


def test_replication_summary_means_differ_by_d_r(client: TestClient):
    """Each strategy's mean time to depart covers the same passengers as D_r."""
    body = client.post(
        "/simulation/replication-comparison", json={**SETTINGS, "replications": 1}
    ).json()
    summary = body["summaries"][0]

    # Float means over about 1400 passengers of up to 3600 s round by about
    # 1e-9 s, well inside 1e-6 s
    assert summary["holding_mean_s"] - summary["no_holding_mean_s"] == pytest.approx(
        summary["mean_difference_s"], abs=1e-6
    )


CONNECTION = SETTINGS["connection_id"]


def stand_in_run(seed=7, duration_s=3600.0, connection_id=CONNECTION):
    """A stand-in run with only the fields check_pair reads."""
    outcome = PassengerOutcome(
        passenger_id="p", connection_id=connection_id, alighting_s=0
    )
    return SimpleNamespace(
        seed=seed, duration_s=duration_s, passenger_outcomes=[outcome]
    )


def test_check_pair_accepts_runs_of_one_replication():
    check_pair(stand_in_run(), stand_in_run(), 7, CONNECTION)


@pytest.mark.parametrize(
    ("holding", "no_holding", "match"),
    [
        (stand_in_run(seed=8), stand_in_run(), "seeds"),
        (stand_in_run(), stand_in_run(seed=8), "seeds"),
        (stand_in_run(), stand_in_run(duration_s=73800.0), "last"),
        (stand_in_run(connection_id="mcgill-rem-green"), stand_in_run(), "connections"),
        (stand_in_run(), stand_in_run(connection_id="mcgill-rem-green"), "connections"),
    ],
)
def test_check_pair_rejects_runs_that_are_not_a_pair(holding, no_holding, match):
    """A mixed-up seed, run length or connection becomes a logged 500."""
    with pytest.raises(ValueError, match=match):
        check_pair(holding, no_holding, 7, CONNECTION)


def test_replication_comparison_reports_a_mixed_up_pair_as_a_500(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
):
    """A no-holding run back from the wrong seed fails the request, logged."""
    run_without_cache = simulation_run.SimulationRunService.run_without_cache

    def wrong_seed_without_holding(service, request):
        response = run_without_cache(service, request)
        if request.strategy != SETTINGS["strategy"]:
            return response.model_copy(update={"seed": response.seed + 1})
        return response

    monkeypatch.setattr(
        simulation_run.SimulationRunService,
        "run_without_cache",
        wrong_seed_without_holding,
    )
    response = TestClient(create_app()).post(
        "/simulation/replication-comparison", json={**SETTINGS, "replications": 1}
    )

    assert response.status_code == 500
    assert "seeds" in caplog.text


def test_replication_rows_keep_passengers_who_never_left():
    """Rows cover everyone in both runs; D_r covers only those who left (#545)."""

    def run(request: SimulationRunRequest) -> SimpleNamespace:
        # The run ends at 1000 s and everyone gets off at 100 s. "a" leaves at
        # 200 s either way, "b" at 400 s without holding only, "c" in neither
        # run, and "d" exists without holding only
        departures_s = {"a": 200, "b": None, "c": None}
        if request.strategy == NO_HOLDING_STRATEGY:
            departures_s = {"a": 200, "b": 400, "c": None, "d": 200}
        return SimpleNamespace(
            seed=request.master_seed,
            duration_s=1000,
            start_clock_s=0,
            # No holds, for the summary board's numbers of the pair (#476)
            passenger_metrics=SimpleNamespace(successful_connections=1),
            decisions=[],
            estimates=[],
            passenger_outcomes=[
                PassengerOutcome(
                    passenger_id=passenger_id,
                    connection_id=CONNECTION,
                    alighting_s=100,
                    departure_s=departure_s,
                )
                for passenger_id, departure_s in departures_s.items()
            ],
        )

    service = SimpleNamespace(
        starting_conditions=lambda _: SimpleNamespace(duration_s=1000, master_seed=42),
        run_without_cache=run,
    )
    request = SimulationRunRequest(
        connection_id=CONNECTION, strategy="connection_protection"
    )
    _, (replication,) = run_replication_pairs(service, request, 1)

    # "a": 200 - 100 = 100 in both. "b": 1000 - 100 = 900 and 400 - 100 = 300
    assert replication.rows == [
        (100, (100, 100), True, True),
        (100, (900, 300), False, True),
        (100, None, False, False),
    ]
    # D_r still covers "a" and "b" only: (0 + 600) / 2 = 300
    assert replication.summary.matched_passengers == 2
    assert replication.summary.mean_difference_s == 300
    # With no holds the pair's board numbers gain, save and lose nothing (#476)
    assert replication.headline.connections_gained == 0
    assert replication.headline.time_saved_s == 0
    assert replication.headline.time_lost_s == 0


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
    assert stats.replications_used == 1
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


def test_interval_statistics_match_hand_calculation():
    """Y = [1, 2, 6]: mean 3, s = 2.6458, SE = 1.5275, t(df = 2) = 4.3027."""
    estimate = interval_statistics([1.0, 2.0, 6.0])

    # The hand values are rounded to 4 decimals, so 1e-4 (1e-3 for the
    # bounds, which add two rounded terms) is the tightest fair tolerance
    assert estimate.mean_s == pytest.approx(3.0)
    assert estimate.sample_std_s == pytest.approx(2.6458, abs=1e-4)
    assert estimate.standard_error_s == pytest.approx(1.5275, abs=1e-4)
    assert estimate.confidence_interval_s == pytest.approx((-3.5725, 9.5725), abs=1e-3)


@pytest.mark.parametrize(("values", "mean"), [([], None), ([40.0], 40.0)])
def test_interval_statistics_need_two_values_for_an_interval(
    values: list[float], mean: float | None
):
    """One value has a mean but no spread; no values have neither."""
    estimate = interval_statistics(values)

    assert estimate.mean_s == mean
    assert estimate.sample_std_s is None
    assert estimate.standard_error_s is None
    assert estimate.confidence_interval_s is None


@pytest.mark.parametrize("values", [[], [40.0], [1.0, 2.0]])
def test_interval_statistics_reject_a_level_without_a_table(values: list[float]):
    """The level is checked before the short-sample return, so a bucket
    holding one value cannot slip an unsupported level through."""
    with pytest.raises(ValueError, match="confidence_level"):
        interval_statistics(values, 0.5)


@given(
    values=st.lists(
        st.floats(min_value=-3600, max_value=3600, allow_nan=False),
        min_size=2,
        max_size=MAX_REPLICATIONS,
    ),
    level=st.sampled_from(CONFIDENCE_LEVELS),
)
def test_interval_statistics_contain_their_mean(values: list[float], level: float):
    """Any 2 to MAX_REPLICATIONS values within an hour either way give an
    interval centred on the mean, at every level a request may choose."""
    estimate = interval_statistics(values, level)

    assert estimate.confidence_interval_s is not None
    lower, upper = estimate.confidence_interval_s
    assert lower <= estimate.mean_s <= upper
    # Subtracting near 3600 s loses about 1e-12 s, far inside 1e-9 s
    assert estimate.mean_s - lower == pytest.approx(upper - estimate.mean_s, abs=1e-9)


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


@pytest.mark.parametrize(
    ("level", "interval"),
    [
        # D = [1, 2, 6]: mean 3, s = sqrt((4 + 1 + 9) / 2) = 2.6458,
        # SE = 2.6458 / sqrt(3) = 1.5275, half-width = t(df = 2) * SE
        (0.90, (-1.4604, 7.4604)),  # t = 2.9200, half-width 4.4604
        (0.95, (-3.5725, 9.5725)),  # t = 4.3027, half-width 6.5725
        (0.99, (-12.1604, 18.1604)),  # t = 9.9248, half-width 15.1604
    ],
)
def test_replication_statistics_use_the_exact_t_value_for_each_level(
    level: float, interval: tuple[float, float]
):
    """Hand-calculated intervals at every level a request may choose (#279)."""
    stats = replication_statistics([1.0, 2.0, 6.0], level)

    assert stats.mean_difference_s == pytest.approx(3.0)
    assert stats.sample_std_s == pytest.approx(2.6458, abs=1e-4)
    assert stats.confidence_level == level
    assert stats.confidence_interval_s == pytest.approx(interval, abs=1e-3)


def test_replication_statistics_reject_a_level_without_a_table():
    with pytest.raises(ValueError, match="confidence_level"):
        replication_statistics([1.0, 2.0, 6.0], 0.5)


def test_replication_comparison_default_confidence_level_is_95_percent(
    client: TestClient,
):
    response = client.post("/simulation/replication-comparison", json=SETTINGS)
    assert response.json()["statistics"]["confidence_level"] == pytest.approx(0.95)


def test_replication_comparison_uses_the_requested_confidence_level(
    client: TestClient,
):
    """The route passes the level through; the interval matches the 99% table."""
    response = client.post(
        "/simulation/replication-comparison",
        json={**SETTINGS, "confidence_level": 0.99},
    )

    assert response.status_code == 200
    body = response.json()
    differences = [summary["mean_difference_s"] for summary in body["summaries"]]
    expected = replication_statistics(differences, 0.99)
    assert body["statistics"]["confidence_level"] == pytest.approx(0.99)
    assert body["statistics"]["replications_used"] == expected.replications_used
    assert body["statistics"]["required_replications"] == expected.required_replications
    assert body["statistics"]["confidence_interval_s"] == pytest.approx(
        expected.confidence_interval_s
    )


@pytest.mark.parametrize("bad_value", [0, 1, -0.1, 1.5, 0.5])
def test_replication_comparison_rejects_unsupported_confidence_levels(
    client: TestClient, bad_value: float
):
    """Out of range, or in range but without an exact t table (0.5)."""
    response = client.post(
        "/simulation/replication-comparison",
        json={**SETTINGS, "confidence_level": bad_value},
    )
    assert response.status_code == 422


def test_master_seed_changes_the_run_id_only_when_set():
    """An unset seed keeps the old run ID; each override gets its own cache entry."""
    plain = SimulationRunRequest(connection_id="mcgill-rem-green")
    seeded = SimulationRunRequest(connection_id="mcgill-rem-green", master_seed=7)
    other = SimulationRunRequest(connection_id="mcgill-rem-green", master_seed=8)

    # The default run length is left out too (#452), so this is the same
    # body the run ID hashed before either field existed
    unset = {"master_seed", "run_length"}
    unset_json = plain.model_dump_json(exclude=unset).encode("utf-8")
    assert plain.run_id == hashlib.sha256(unset_json).hexdigest()
    assert len({plain.run_id, seeded.run_id, other.run_id}) == 3


def test_required_replications_matches_section_10_formula():
    """The pilot's numbers by hand: z = 1.9600 + 0.8416 = 2.8016,
    2.8016 * 2.3449 / 2 = 3.2847, squared 10.79, rounded up to 11."""
    assert required_replications(2.3449, 2.0, alpha=0.05, power=0.8) == 11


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


@pytest.mark.parametrize(
    ("level", "delta", "expected"),
    [
        # D = [1, 2, 6] has s = 2.6458; z(power 0.8) = 0.8416
        (0.95, 2.0, 14),  # (1.9600 + 0.8416) * 2.6458 / 2 = 3.7061, squared 13.74
        (0.99, 2.0, 21),  # (2.5758 + 0.8416) * 2.6458 / 2 = 4.5209, squared 20.44
        (0.95, 4.0, 4),  # half of 3.7061 = 1.8531, squared 3.43
    ],
)
def test_replication_statistics_report_the_required_replications(
    level: float, delta: float, expected: int
):
    """The count uses the same confidence level as the interval (#439)."""
    stats = replication_statistics([1.0, 2.0, 6.0], level, delta)

    assert stats.detectable_difference_s == delta
    assert stats.required_replications == expected


@pytest.mark.parametrize(
    "differences",
    [[None, 40.0], [5.0, 5.0, 5.0]],
    ids=["one-value", "no-spread"],
)
def test_replication_statistics_give_no_count_without_a_spread(
    differences: list[float | None],
):
    """No D_r spread (one value, or every value equal) means nothing to plan from."""
    assert replication_statistics(differences).required_replications is None


@pytest.mark.parametrize("bad_value", [0, -1.0])
def test_replication_comparison_rejects_a_non_positive_detectable_difference(
    client: TestClient, bad_value: float
):
    response = client.post(
        "/simulation/replication-comparison",
        json={**SETTINGS, "detectable_difference_s": bad_value},
    )
    assert response.status_code == 422
