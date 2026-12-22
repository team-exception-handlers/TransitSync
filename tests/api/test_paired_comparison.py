# AI contribution: 50% or more AI-generated
"""Each strategy's time to depart across paired replications (#280), and the
passengers the run end cut short in each bucket (#545)."""

from statistics import fmean

import pytest
from hypothesis import given
from hypothesis import strategies as st

from api.paired_comparison import (
    BUCKET_S,
    BucketSummary,
    ReplicationTimes,
    strategy_results,
    summarize_buckets,
)
from api.passenger_split import PassengerRow
from api.simulation_comparison import NO_HOLDING_STRATEGY
from api.simulation_replication import MAX_REPLICATIONS

HOLDING = "connection_protection"


def summary(means, *, capped=(0, 0), left_out=0, passengers=1):
    """One replication's bucket, by default one passenger and nobody cut short."""
    return BucketSummary(means, capped, left_out, passengers)


# Four replications, as (holding, no holding) mean times to depart in seconds.
# The first has passengers in bucket 0 only, the second in both buckets, the
# third in bucket 300 only, and the last has no passenger to compare
REPLICATIONS = [
    ReplicationTimes(overall=(80.0, 300.0), buckets={0: summary((80.0, 300.0))}),
    ReplicationTimes(
        overall=(60.0, 200.0),
        buckets={0: summary((50.0, 180.0)), 300: summary((70.0, 220.0))},
    ),
    ReplicationTimes(overall=(100.0, 250.0), buckets={300: summary((100.0, 250.0))}),
    ReplicationTimes(overall=None, buckets={}),
]


def row(alighting_s, times_s, *, held=True, baseline=True):
    """A passenger's row; held and baseline say if they left in that run."""
    return PassengerRow(alighting_s, times_s, held, baseline)


def test_summarize_buckets_group_by_five_minutes_of_no_holding_alighting():
    # Alighting, then (Y_hold, Y_no_hold). 100 s and 299 s fall in [0, 300):
    # holding (80 + 20) / 2 = 50, no holding (300 + 60) / 2 = 180.
    # 300 s starts the next bucket: (10, 20)
    rows = [
        row(100.0, (80.0, 300.0)),
        row(299.0, (20.0, 60.0)),
        row(300.0, (10.0, 20.0)),
    ]

    assert summarize_buckets(rows) == {
        0: summary((50.0, 180.0), passengers=2),
        300: summary((10.0, 20.0)),
    }


def test_summarize_buckets_count_passengers_the_run_end_cut_short():
    # The run ends at 3600 s, which stands in for a missing departure. One
    # passenger left in both runs, one only without holding (3600 - 3400 = 200)
    # and two only with holding (3600 - 3450 = 150, 3600 - 3480 = 120).
    # Holding (100 + 200 + 90 + 50) / 4 = 110, no holding
    # (130 + 80 + 150 + 120) / 4 = 120. The fifth left in neither run, so they
    # are counted but change no mean. In [3000, 3300) nobody left: no mean
    rows = [
        row(3300.0, (100.0, 130.0)),
        row(3400.0, (200.0, 80.0), held=False),
        row(3450.0, (90.0, 150.0), baseline=False),
        row(3480.0, (50.0, 120.0), baseline=False),
        row(3500.0, None, held=False, baseline=False),
        row(3200.0, None, held=False, baseline=False),
    ]

    assert summarize_buckets(rows) == {
        3000: summary(None, left_out=1),
        3300: summary((110.0, 120.0), capped=(1, 2), left_out=1, passengers=5),
    }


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
        ReplicationTimes(overall=(80.0, 300.0), buckets={600: summary((80.0, 300.0))})
    ]
    holding, _ = strategy_results(HOLDING, replications)

    assert holding.confidence_interval_s is None
    (bucket,) = holding.buckets
    assert (bucket.start_s, bucket.replications_used, bucket.mean_s) == (600, 1, 80.0)
    assert bucket.confidence_interval_s is None


def test_bucket_counts_are_totals_over_every_replication():
    # The second replication has nobody who left, so it adds its 5 left out
    # passengers but no mean. Holding: capped 2 + 0 + 1 = 3, no holding:
    # 0 + 0 + 4 = 4, left out: 3 + 5 + 0 = 8, passengers: 10 + 5 + 20 = 35
    buckets = [
        summary((100.0, 200.0), capped=(2, 0), left_out=3, passengers=10),
        summary(None, left_out=5, passengers=5),
        summary((120.0, 240.0), capped=(1, 4), passengers=20),
    ]
    replications = [ReplicationTimes((100.0, 200.0), {3300: b}) for b in buckets]
    results = strategy_results(HOLDING, replications)

    (held,), (base,) = (result.buckets for result in results)
    assert (held.capped_passengers, base.capped_passengers) == (3, 4)
    assert held.left_out_passengers == base.left_out_passengers == 8
    assert held.passengers == base.passengers == 35
    # Means (100 + 120) / 2 and (200 + 240) / 2, over the two with one
    assert held.replications_used == base.replications_used == 2
    assert (held.mean_s, base.mean_s) == (110.0, 220.0)


# Getting off at the 3600 s run end itself starts one more bucket
@pytest.mark.parametrize(("alighting_s", "start_s"), [(3599.0, 3300), (3600.0, 3600)])
def test_a_bucket_where_nobody_left_has_counts_but_no_mean(alighting_s, start_s):
    # 5 + 2 = 7 passengers left out over two replications
    passenger = row(alighting_s, None, held=False, baseline=False)
    replications = [
        ReplicationTimes(None, summarize_buckets([passenger] * left_out))
        for left_out in (5, 2)
    ]
    for result in strategy_results(HOLDING, replications):
        (bucket,) = result.buckets
        assert (bucket.start_s, bucket.replications_used) == (start_s, 0)
        assert bucket.mean_s is None
        assert bucket.confidence_interval_s is None
        assert (bucket.capped_passengers, bucket.left_out_passengers) == (0, 7)
        assert bucket.passengers == 7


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
counts = st.integers(min_value=0, max_value=200)
# A bucket exists only if someone is in it
totals = st.integers(min_value=1, max_value=200)


def bucket_with_a_mean(means, capped, left_out, left_in_both):
    """A bucket whose passengers are the sum of its separate groups."""
    return BucketSummary(means, capped, left_out, sum(capped) + left_out + left_in_both)


# A bucket has a mean, or only passengers who never left
bucket_summaries = st.one_of(
    st.builds(bucket_with_a_mean, pairs, st.tuples(counts, counts), counts, totals),
    totals.map(lambda n: BucketSummary(None, (0, 0), n, n)),
)
replication_times = st.builds(
    ReplicationTimes,
    overall=st.one_of(st.none(), pairs),
    buckets=st.dictionaries(
        st.sampled_from(range(0, 3600, BUCKET_S)), bucket_summaries, max_size=12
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
    # Every bucket with passengers appears once, in time order, for both strategies
    assert [bucket.start_s for bucket in holding.buckets] == starts
    assert [bucket.start_s for bucket in no_holding.buckets] == starts
    for held, base in zip(holding.buckets, no_holding.buckets, strict=True):
        pairs_here = [
            r.buckets[held.start_s].means
            for r in replications
            if held.start_s in r.buckets and r.buckets[held.start_s].means
        ]
        assert held.replications_used == base.replications_used == len(pairs_here)
        if not pairs_here:
            assert held.mean_s is None
            assert base.mean_s is None
            continue
        differences = [h - n for h, n in pairs_here]
        assert held.mean_s - base.mean_s == pytest.approx(fmean(differences), abs=1e-6)


alightings = st.floats(min_value=0, max_value=3600)
# Left in both runs or with holding only, then left without holding only
left_rows = st.one_of(
    st.builds(row, alightings, pairs, baseline=st.booleans()),
    st.builds(row, alightings, pairs, held=st.just(False)),
)
never_left = st.builds(
    row, alightings, st.none(), held=st.just(False), baseline=st.just(False)
)


@given(st.lists(left_rows, max_size=20), st.lists(never_left, max_size=20))
def test_passengers_who_never_left_change_no_mean(left, stayed):
    """They are all counted, and every mean and capped count stays the same."""
    before = summarize_buckets(left)
    after = summarize_buckets([*left, *stayed])

    assert sum(b.left_out for b in after.values()) == len(stayed)
    assert sum(b.passengers for b in after.values()) == len(left) + len(stayed)
    for start, seen in after.items():
        expected = before.get(start, summary(None))
        assert seen.means == expected.means
        assert seen.capped == expected.capped
