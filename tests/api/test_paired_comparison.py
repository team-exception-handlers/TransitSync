# AI contribution: 50% or more AI-generated
"""Each strategy's time to depart across paired replications (#280)."""

from statistics import fmean

import pytest
from hypothesis import given
from hypothesis import strategies as st

from api.paired_comparison import (
    BUCKET_S,
    ReplicationTimes,
    bucket_means,
    strategy_results,
)
from api.passenger_split import PassengerRow
from api.simulation_comparison import NO_HOLDING_STRATEGY
from api.simulation_replication import MAX_REPLICATIONS

HOLDING = "connection_protection"

# Four replications, as (holding, no holding) mean times to depart in seconds.
# The first has passengers in bucket 0 only, the second in both buckets, the
# third in bucket 300 only, and the last has no passenger to compare
REPLICATIONS = [
    ReplicationTimes(overall=(80.0, 300.0), buckets={0: (80.0, 300.0)}),
    ReplicationTimes(
        overall=(60.0, 200.0), buckets={0: (50.0, 180.0), 300: (70.0, 220.0)}
    ),
    ReplicationTimes(overall=(100.0, 250.0), buckets={300: (100.0, 250.0)}),
    ReplicationTimes(overall=None, buckets={}),
]


def row(alighting_s, times_s, *, held=True, baseline=True):
    """A passenger's row; held and baseline say if they left in that run."""
    return PassengerRow(alighting_s, times_s, held, baseline)


def test_bucket_means_group_by_five_minutes_of_no_holding_alighting():
    # Alighting, then (Y_hold, Y_no_hold). 100 s and 299 s fall in [0, 300):
    # holding (80 + 20) / 2 = 50, no holding (300 + 60) / 2 = 180.
    # 300 s starts the next bucket: (10, 20)
    rows = [
        row(100.0, (80.0, 300.0)),
        row(299.0, (20.0, 60.0)),
        row(300.0, (10.0, 20.0)),
    ]

    assert bucket_means(rows) == {0: (50.0, 180.0), 300: (10.0, 20.0)}


def test_bucket_means_skip_passengers_who_never_left():
    # The run ends at 3600 s. In [3300, 3600), one passenger left in both runs
    # (100, 120) and one only without holding, so the run end stands in with
    # holding (3600 - 3400 = 200): holding (100 + 200) / 2 = 150, no holding
    # (120 + 80) / 2 = 100. The third left in neither run and changes nothing.
    # In [3000, 3300) nobody left, so that bucket has no mean
    rows = [
        row(3300.0, (100.0, 120.0)),
        row(3400.0, (200.0, 80.0), held=False),
        row(3500.0, None, held=False, baseline=False),
        row(3200.0, None, held=False, baseline=False),
    ]

    assert bucket_means(rows) == {3300: (150.0, 100.0)}


def test_strategy_results_name_holding_then_no_holding():
    holding, no_holding = strategy_results(HOLDING, REPLICATIONS)

    assert holding.strategy == HOLDING
    assert no_holding.strategy == NO_HOLDING_STRATEGY


def test_overall_means_and_intervals_match_hand_calculation():
    # Hand values are rounded to 4 decimals, so 1e-3 covers the bounds.
    # Holding [80, 60, 100]: mean 80, s = sqrt((0 + 400 + 400) / 2) = 20,
    # SE = 20 / sqrt(3) = 11.5470, t(df = 2) = 4.3027, half-width 49.6833.
    # No holding [300, 200, 250]: mean 250, s = 50, SE = 28.8675,
    # half-width 124.2074. The fourth replication has no value
    holding, no_holding = strategy_results(HOLDING, REPLICATIONS)

    assert holding.replications_used == no_holding.replications_used == 3
    assert holding.mean_s == pytest.approx(80.0)
    assert holding.confidence_interval_s == pytest.approx((30.3167, 129.6833), abs=1e-3)
    assert no_holding.mean_s == pytest.approx(250.0)
    assert no_holding.confidence_interval_s == pytest.approx(
        (125.7926, 374.2074), abs=1e-3
    )


def test_bucket_means_and_intervals_match_hand_calculation():
    # Hand values are rounded to 3 decimals, so 1e-3 covers the bounds.
    # Each bucket has two replications, so t(df = 1) = 12.7062.
    # Bucket 0, holding [80, 50]: mean 65, s = sqrt(225 + 225) = 21.2132,
    # SE = 15, half-width 190.593. No holding [300, 180]: mean 240,
    # SE = 60, half-width 762.372.
    # Bucket 300, holding [70, 100]: mean 85, SE = 15. No holding [220, 250]:
    # mean 235, SE = 15
    holding, no_holding = strategy_results(HOLDING, REPLICATIONS)

    assert [(b.start_s, b.end_s, b.replications_used) for b in holding.buckets] == [
        (0, 300, 2),
        (300, 600, 2),
    ]
    first, second = holding.buckets
    assert first.mean_s == pytest.approx(65.0)
    assert first.confidence_interval_s == pytest.approx((-125.593, 255.593), abs=1e-3)
    assert second.confidence_interval_s == pytest.approx((-105.593, 275.593), abs=1e-3)
    first, second = no_holding.buckets
    assert first.confidence_interval_s == pytest.approx((-522.372, 1002.372), abs=1e-3)
    assert second.mean_s == pytest.approx(235.0)


def test_a_bucket_with_one_replication_has_a_mean_but_no_interval():
    replications = [
        ReplicationTimes(overall=(80.0, 300.0), buckets={600: (80.0, 300.0)})
    ]
    holding, _ = strategy_results(HOLDING, replications)

    assert holding.confidence_interval_s is None
    (bucket,) = holding.buckets
    assert (bucket.start_s, bucket.replications_used, bucket.mean_s) == (600, 1, 80.0)
    assert bucket.confidence_interval_s is None


def test_no_compared_passengers_gives_no_mean_and_no_buckets():
    holding, no_holding = strategy_results(HOLDING, [REPLICATIONS[-1]])

    for result in (holding, no_holding):
        assert (result.replications_used, result.mean_s, result.buckets) == (
            0,
            None,
            [],
        )


def test_strategy_results_reject_a_level_without_a_table():
    with pytest.raises(ValueError, match="confidence_level"):
        strategy_results(HOLDING, REPLICATIONS, 0.5)


times = st.floats(min_value=0, max_value=7200)
pairs = st.tuples(times, times)
replication_times = st.builds(
    ReplicationTimes,
    overall=st.one_of(st.none(), pairs),
    buckets=st.dictionaries(
        st.sampled_from(range(0, 3600, BUCKET_S)), pairs, max_size=12
    ),
)


@given(st.lists(replication_times, min_size=1, max_size=MAX_REPLICATIONS))
def test_mean_difference_is_the_mean_paired_difference(replications):
    """Both strategies use the same replications overall and in every bucket,
    so the difference of their means is the mean of the paired differences."""
    holding, no_holding = strategy_results(HOLDING, replications)

    overall = [h - n for h, n in (r.overall for r in replications if r.overall)]
    starts = sorted({start for r in replications for start in r.buckets})
    assert holding.replications_used == no_holding.replications_used == len(overall)
    # Means of up to 50 times under 7200 s round by about 1e-12 s, far inside 1e-6 s
    if overall:
        assert holding.mean_s - no_holding.mean_s == pytest.approx(
            fmean(overall), abs=1e-6
        )
    # Every bucket with data appears once, in time order, for both strategies
    assert [bucket.start_s for bucket in holding.buckets] == starts
    assert [bucket.start_s for bucket in no_holding.buckets] == starts
    for held, base in zip(holding.buckets, no_holding.buckets, strict=True):
        pairs_here = [
            r.buckets[held.start_s] for r in replications if held.start_s in r.buckets
        ]
        assert held.replications_used == base.replications_used == len(pairs_here)
        differences = [h - n for h, n in pairs_here]
        assert held.mean_s - base.mean_s == pytest.approx(fmean(differences), abs=1e-6)
