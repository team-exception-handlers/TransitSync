# AI contribution: 50% or more AI-generated
"""Check the distribution policy with independent expectations."""

import pytest
from hypothesis import given
from hypothesis import strategies as st

from api.connection_time_distribution import compute_connection_time_distribution
from api.passenger_outcomes import PassengerOutcome


def outcomes(*times):
    """Build passenger records from observed seconds or unknown durations."""
    return [
        PassengerOutcome(
            passenger_id=str(index),
            connection_id="mcgill-rem-green",
            alighting_s=0,
            transfer_time_s=value,
        )
        for index, value in enumerate(times)
    ]


def test_uses_transfer_duration_including_later_boarded_misses():
    """Other passenger timestamps and delay must not replace transfer time."""
    passengers = [
        PassengerOutcome(
            passenger_id="later",
            connection_id="mcgill-rem-green",
            alighting_s=100,
            boarding_s=280,
            departure_s=300,
            transfer_time_s=180,
            delay_s=90,
            status="missed",
        ),
        PassengerOutcome(
            passenger_id="first",
            connection_id="mcgill-rem-green",
            alighting_s=100,
            boarding_s=160,
            transfer_time_s=60,
            status="made",
        ),
    ]
    result = compute_connection_time_distribution(passengers)
    assert result.observed_count == 2
    assert result.bins[2].count == 1
    assert result.bins[6].count == 1
    # Midpoint of 60 and 180 is 120; P95 is 60 + 0.95 * 120 = 174.
    assert result.median_s == 120
    assert result.p95_s == pytest.approx(174, abs=1e-9)


@pytest.mark.parametrize("edge", range(0, 601, 30))
def test_exact_edges_enter_the_right_bin_except_the_closed_last_edge(edge):
    """Every internal boundary belongs to its right-hand interval."""
    result = compute_connection_time_distribution(outcomes(edge))
    expected_index = min(edge // 30, 19)
    assert result.bins[expected_index].count == 1
    assert sum(item.count for item in result.bins) == 1
    assert result.overflow_count == 0


@pytest.mark.parametrize(
    ("value", "expected_index"),
    [(29.999, 0), (30.001, 1), (569.999, 18), (599.999, 19)],
)
def test_values_adjacent_to_edges_stay_in_the_correct_interval(value, expected_index):
    """Fractional durations must not be rounded before binning."""
    result = compute_connection_time_distribution(outcomes(value))
    assert result.bins[expected_index].count == 1
    assert sum(item.count for item in result.bins) == 1


@pytest.mark.parametrize("times", [[], [None, None]])
def test_empty_observations_keep_the_full_range_and_null_percentiles(times):
    """Unknown transfers remain visible through the incomplete count."""
    result = compute_connection_time_distribution(outcomes(*times))
    assert [(item.lower_s, item.upper_s) for item in result.bins] == [
        (lower, lower + 30) for lower in range(0, 600, 30)
    ]
    assert [item.count for item in result.bins] == [0] * 20
    assert result.observed_count == 0
    assert result.incomplete_count == len(times)
    assert result.overflow_count == 0
    assert result.median_s is None
    assert result.p95_s is None


@pytest.mark.parametrize("value", [0, 135.25, 660])
def test_single_observation_is_both_percentiles(value):
    """A singleton needs no interpolation or special replacement value."""
    result = compute_connection_time_distribution(outcomes(value))
    assert result.median_s == value
    assert result.p95_s == value


@pytest.mark.parametrize(
    ("times", "median", "p95"),
    [
        ([60, 120, 180, 240], 150, 231),
        ([0, 30, 90], 30, 84),
        ([60, 660], 360, 630),
        ([660, 720], 690, 717),
    ],
)
def test_percentiles_interpolate_raw_values_including_overflow(times, median, p95):
    """Linear interpolation uses rank (n - 1) * q, including the long tail."""
    result = compute_connection_time_distribution(outcomes(*times))
    assert result.median_s == median
    # One nanosecond tolerance covers floating-point interpolation error.
    assert result.p95_s == pytest.approx(p95, abs=1e-9)


def test_overflow_is_strictly_above_600_and_incomplete_is_separate():
    """Exactly ten minutes belongs to the last finite bin."""
    result = compute_connection_time_distribution(outcomes(600, 600.001, None))
    assert result.bins[-1].count == 1
    assert result.overflow_count == 1
    assert result.observed_count == 2
    assert result.incomplete_count == 1


@pytest.mark.parametrize("value", [-0.001, float("nan"), float("inf"), -float("inf")])
def test_invalid_recorded_duration_is_rejected(value):
    """Invalid observations must not disappear into an apparently valid chart."""
    passengers = outcomes(value)
    with pytest.raises(
        ValueError, match="^transfer_time_s must be finite and non-negative$"
    ):
        compute_connection_time_distribution(passengers)


def test_calculation_preserves_input_records():
    """Sorting or filtering for statistics must not mutate passenger outcomes."""
    passengers = outcomes(240, None, 60, 660)
    before = [passenger.model_dump() for passenger in passengers]
    compute_connection_time_distribution(passengers)
    assert [passenger.model_dump() for passenger in passengers] == before


@given(st.lists(st.one_of(st.none(), st.integers(min_value=0, max_value=3600))))
def test_every_passenger_is_accounted_for(times):
    """Counts conserve both observed and incomplete passenger populations."""
    result = compute_connection_time_distribution(outcomes(*times))
    assert sum(item.count for item in result.bins) + result.overflow_count == (
        result.observed_count
    )
    assert result.observed_count + result.incomplete_count == len(times)
