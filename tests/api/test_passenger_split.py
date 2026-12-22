# AI contribution: 50% or more AI-generated
"""Better off, worse off and unaffected passengers with a 30 s threshold (#284),
each passenger's time to depart with and without holding (#280), and the rows
that keep those who never left (#545)."""

import pytest
from hypothesis import given
from hypothesis import strategies as st

from api.passenger_outcomes import MatchedPassenger, PassengerOutcome
from api.passenger_split import (
    classify,
    outcome_difference,
    passenger_row,
    split_passengers,
    time_to_depart,
    time_to_depart_means,
)

RUN_END_S = 1000


def side(departure_s, alighting_s=0):
    return PassengerOutcome(
        passenger_id="p",
        connection_id="link",
        alighting_s=alighting_s,
        departure_s=departure_s,
    )


def pair(held_s, baseline_s, *, missing=False):
    """A passenger leaving at held_s with holding and baseline_s without (s)."""
    return MatchedPassenger(
        passenger_id="p",
        selected_strategy=None if missing else side(held_s),
        without_holding=side(baseline_s),
    )


@pytest.mark.parametrize(
    ("difference", "group"),
    [
        (-120, "better_off"),
        (-30.5, "better_off"),
        (-30, "unaffected"),
        (0, "unaffected"),
        (30, "unaffected"),
        (30.5, "worse_off"),
    ],
)
def test_threshold_boundaries(difference, group):
    assert classify(difference) == group


def test_split_counts_groups_and_averages_saved_and_lost_time():
    # D = held - baseline: -120 and -40 saved; -30, 0 and 30 unaffected;
    # 31 and 90 lost. Saved 120 + 40 = 160 (mean 80), lost 31 + 90 = 121 (60.5).
    # Leaving in neither run or missing from one is not compared
    matched = [
        pair(380, 500),
        pair(460, 500),
        pair(470, 500),
        pair(500, 500),
        pair(530, 500),
        pair(531, 500),
        pair(590, 500),
        pair(None, None),
        pair(400, 500, missing=True),
    ]
    split = split_passengers(matched, RUN_END_S)

    assert (split.better_off, split.worse_off, split.unaffected) == (2, 2, 3)
    assert split.not_compared == 2
    assert split.left_in_one_run == 0
    # Sent with the split, so the Compare screen uses the same threshold
    assert split.unaffected_threshold_s == 30
    assert split.total_time_saved_s == 160
    assert split.average_time_saved_s == 80
    assert split.total_time_lost_s == 121
    assert split.average_time_lost_s == 60.5


def test_no_comparable_passengers_gives_zero_counts_and_no_averages():
    split = split_passengers([pair(None, None)], RUN_END_S)

    assert (split.better_off, split.worse_off, split.unaffected) == (0, 0, 0)
    assert split.not_compared == 1
    assert split.total_time_saved_s == split.total_time_lost_s == 0
    assert split.average_time_saved_s is split.average_time_lost_s is None


def test_leaving_in_one_run_only_uses_the_run_end_for_the_other_run():
    # Run end 1000 s. Left at 700 s with holding only: D = 700 - 1000 = -300,
    # better off. Left at 900 s without holding only: D = 1000 - 900 = 100,
    # worse off. Left at 990 s with holding only: D = -10, unaffected as far as
    # the run can tell (review on #418)
    matched = [pair(700, None), pair(None, 900), pair(990, None)]
    split = split_passengers(matched, RUN_END_S)

    assert (split.better_off, split.worse_off, split.unaffected) == (1, 1, 1)
    assert split.left_in_one_run == 3
    assert split.not_compared == 0
    assert split.total_time_saved_s == 300
    assert split.total_time_lost_s == 100


# Worked example: the passenger alights at 100 s without
# holding. Train T1 leaves at 160 s, or 180 s when held; T2 leaves at 400 s
@pytest.mark.parametrize(
    ("held", "baseline", "expected"),
    [
        # A reaches the platform at 170 s: misses T1 and takes T2 without
        # holding (400 - 100 = 300), catches the held T1 (180 - 100 = 80)
        (side(180, alighting_s=100), side(400, alighting_s=100), (80, 300)),
        # B reaches it at 150 s and takes T1 either way: 60 without holding,
        # 80 with it, because the hold keeps B on board 20 s longer
        (side(180, alighting_s=100), side(160, alighting_s=100), (80, 60)),
        # A passenger on a late feeder: holding delays their alighting to 115 s.
        # Still counted from the 100 s no-holding alighting, so 80, not 180 - 115 = 65
        (side(180, alighting_s=115), side(160, alighting_s=100), (80, 60)),
        # Still waiting when the 1000 s run ends with holding: 1000 - 100 = 900
        (side(None, alighting_s=100), side(400, alighting_s=100), (900, 300)),
    ],
)
def test_time_to_depart_counts_from_the_no_holding_alighting(held, baseline, expected):
    passenger = MatchedPassenger(
        passenger_id="p", selected_strategy=held, without_holding=baseline
    )
    assert time_to_depart(passenger, RUN_END_S) == expected


@pytest.mark.parametrize("passenger", [pair(400, 500, missing=True), pair(None, None)])
def test_time_to_depart_skips_passengers_without_a_difference(passenger):
    """The same passengers as D are left out: missing from a run or never left."""
    assert time_to_depart(passenger, RUN_END_S) is None
    assert outcome_difference(passenger, RUN_END_S) is None


# Alights at 115 s with holding and 100 s without, so a row built from the wrong
# run's alighting fails. The run ends at 1000 s
@pytest.mark.parametrize(
    ("held_s", "baseline_s", "expected"),
    [
        # Left in both: 180 - 100 = 80 and 400 - 100 = 300
        (180, 400, (100, (80, 300), True, True)),
        # Left in one run only: 1000 - 100 = 900 for the other
        (None, 400, (100, (900, 300), False, True)),
        (180, None, (100, (80, 900), True, False)),
        # Left in neither: the row stays, without times
        (None, None, (100, None, False, False)),
        # Leaving exactly at the run end is a real departure
        (1000, 1000, (100, (900, 900), True, True)),
    ],
)
def test_passenger_row_marks_the_runs_they_left_in(held_s, baseline_s, expected):
    passenger = MatchedPassenger(
        passenger_id="p",
        selected_strategy=side(held_s, alighting_s=115),
        without_holding=side(baseline_s, alighting_s=100),
    )
    assert passenger_row(passenger, RUN_END_S) == expected


@pytest.mark.parametrize(("held", "baseline"), [(None, side(500)), (side(400), None)])
def test_passenger_row_skips_passengers_missing_from_a_run(held, baseline):
    passenger = MatchedPassenger(
        passenger_id="p", selected_strategy=held, without_holding=baseline
    )
    assert passenger_row(passenger, RUN_END_S) is None


def test_means_average_each_strategy_over_the_passengers_compared():
    # Everyone alights at 100 s without holding and the run ends at 1000 s.
    # Holding: 180 - 100 = 80, 180 - 100 = 80, 1000 - 100 = 900, mean 1060 / 3.
    # No holding: 400 - 100 = 300, 160 - 100 = 60, 400 - 100 = 300, mean 220.
    # The last two are missing from a run or left in neither, so they are skipped
    departures_s = [(180, 400), (180, 160), (None, 400), (None, None)]
    matched = [
        MatchedPassenger(
            passenger_id="p",
            selected_strategy=side(held_s, alighting_s=115),
            without_holding=side(baseline_s, alighting_s=100),
        )
        for held_s, baseline_s in departures_s
    ]
    matched.append(pair(400, 500, missing=True))

    means = time_to_depart_means(matched, RUN_END_S)

    # 1060 / 3 does not end in binary, so allow rounding far below 0.1 s shown
    assert means.holding_mean_s == pytest.approx(1060 / 3, abs=1e-9)
    assert means.no_holding_mean_s == 220


@pytest.mark.parametrize("matched", [[], [pair(None, None)]])
def test_means_are_none_when_nobody_can_be_compared(matched):
    assert time_to_depart_means(matched, RUN_END_S) is None


departures = st.one_of(st.none(), st.floats(min_value=0, max_value=RUN_END_S))
alightings = st.floats(min_value=0, max_value=RUN_END_S)


@given(
    held_s=departures,
    baseline_s=departures,
    held_alighting_s=alightings,
    baseline_alighting_s=alightings,
)
def test_time_to_depart_differs_by_d(
    held_s, baseline_s, held_alighting_s, baseline_alighting_s
):
    """Y_hold - Y_no_hold is D for every passenger, so the strategies' means
    differ by D_r (#280)."""
    passenger = MatchedPassenger(
        passenger_id="p",
        selected_strategy=side(held_s, held_alighting_s),
        without_holding=side(baseline_s, baseline_alighting_s),
    )
    times = time_to_depart(passenger, RUN_END_S)
    difference = outcome_difference(passenger, RUN_END_S)

    assert (times is None) == (difference is None)
    if times is not None:
        # Both sides subtract the same alighting time, so only rounding of
        # values up to 1000 s can differ: about 1e-13 s, far inside 1e-9 s
        assert times[0] - times[1] == pytest.approx(difference, abs=1e-9)
