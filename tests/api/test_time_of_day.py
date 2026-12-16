# AI contribution: 50% or more AI-generated
"""Check service-clock bucketing and independent statistics across several hours."""

import pytest

from api.passenger_outcomes import PassengerOutcome
from api.time_of_day import compute_time_of_day_metrics


def outcome(passenger_id, alighting_s, **fields):
    """Create a fixture with alighting time in seconds from the run start."""
    return PassengerOutcome(
        passenger_id=passenger_id,
        connection_id="mcgill",
        alighting_s=alighting_s,
        **fields,
    )


def test_metrics_are_independent_across_a_multi_hour_run():
    """At 08:30, relative times 600, 2400 and 2430 map to 08:40 and 09:10."""
    outcomes = [
        outcome("am", 600, status="made", transfer_time_s=20, delay_s=0),
        outcome("midday-missed", 2400, status="missed", transfer_time_s=50, delay_s=40),
        outcome("midday-made", 2430, status="made", transfer_time_s=30, delay_s=0),
        outcome("still-walking", 7 * 3600),  # 15:30, with no later events
    ]
    bands = compute_time_of_day_metrics(outcomes, start_clock_s=8 * 3600 + 30 * 60)

    assert [band.passenger_metrics.total_affected_passengers for band in bands] == [
        0,
        1,
        2,
        1,
        0,
        0,
    ]
    # Midday transfer average is (50 + 30) / 2; delay is (40 + 0) / 2.
    midday = bands[2].passenger_metrics
    assert midday.model_dump() == {
        "total_affected_passengers": 2,
        "successful_connections": 1,
        "missed_connections": 1,
        "average_transfer_time_s": 40,
        "average_passenger_delay_s": 20,
    }


@pytest.mark.parametrize(
    ("cutoff_s", "previous", "following"),
    [
        (21600, "early", "am"),
        (32400, "am", "midday"),
        (54000, "midday", "pm"),
        (64800, "pm", "evening"),
        (75600, "evening", "late"),
    ],
)
def test_exact_cutoff_starts_the_next_band(cutoff_s, previous, following):
    """Use each cutoff as an exclusive end, including fractional timestamps."""
    outcomes = [outcome("just-before", 14.75), outcome("at-cutoff", 15)]
    bands = compute_time_of_day_metrics(outcomes, start_clock_s=cutoff_s - 15)
    assert [
        (band.band, band.passenger_metrics.total_affected_passengers)
        for band in bands
        if band.passenger_metrics.total_affected_passengers
    ] == [(previous, 1), (following, 1)]
    bands_by_name = {band.band: band for band in bands}
    assert bands_by_name[previous].end_clock_s == cutoff_s
    assert bands_by_name[following].start_clock_s == cutoff_s


def test_empty_run_returns_all_bands_with_zero_counts_and_unknown_averages():
    """Show every period even when the run produced no transfers."""
    bands = compute_time_of_day_metrics([], start_clock_s=0)
    assert [band.band for band in bands] == [
        "early",
        "am",
        "midday",
        "pm",
        "evening",
        "late",
    ]
    for band in bands:
        assert band.passenger_metrics.model_dump() == {
            "total_affected_passengers": 0,
            "successful_connections": 0,
            "missed_connections": 0,
            "average_transfer_time_s": None,
            "average_passenger_delay_s": None,
        }


def test_after_midnight_remains_in_the_same_service_days_late_band():
    """From 23:00, a transfer 90 minutes into the run belongs to late service."""
    outcomes = [outcome("after-midnight", 5400, status="missed")]
    bands = compute_time_of_day_metrics(outcomes, start_clock_s=23 * 3600)
    assert [band.passenger_metrics.missed_connections for band in bands] == [
        0,
        0,
        0,
        0,
        0,
        1,
    ]
    assert bands[-1].end_clock_s is None


@pytest.mark.parametrize("invalid_s", [-1, float("nan"), float("inf")])
def test_invalid_start_clock_raises_before_bucketing(invalid_s):
    """Reject undefined or negative clock origins even for an empty run."""
    with pytest.raises(ValueError, match="start_clock_s"):
        compute_time_of_day_metrics([], start_clock_s=invalid_s)


@pytest.mark.parametrize("invalid_s", [-1, float("nan"), float("inf")])
def test_invalid_alighting_time_is_rejected(invalid_s):
    """Invalid outcome timestamps must not land in a service period."""
    outcomes = [outcome("invalid", invalid_s)]
    with pytest.raises(ValueError, match="alighting_s"):
        compute_time_of_day_metrics(outcomes, start_clock_s=3600)
