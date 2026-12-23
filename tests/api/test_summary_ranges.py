# AI contribution: 50% or more AI-generated
"""Summary board ranges from paired replications, hand-calculated (#476)."""

import pytest

from api.simulation_summary import HoldLengths, SimulationSummary
from api.summary_ranges import summary_ranges

NO_HOLDS = HoldLengths(count=0, typical_s=None, longest_s=None)


def pair(gained, saved_s, lost_s):
    """One replication's summary; only the three headline numbers matter."""
    return SimulationSummary(
        connections_made_holding=10 + gained,
        connections_made_no_holding=10,
        connections_gained=gained,
        connected_by_hold=0,
        time_saved_s=saved_s,
        time_lost_s=lost_s,
        holds=NO_HOLDS,
    )


def test_ranges_match_the_section_10_interval():
    """Gained 1, 3, 5: mean 3, s = 2, half width 4.3027 x 2 / sqrt(3) = 4.9683."""
    ranges = summary_ranges(
        [pair(1, 100.0, 50.0), pair(3, 200.0, 50.0), pair(5, 300.0, 50.0)], 0.95
    )

    gained = ranges.connections_gained
    assert gained.mean == 3
    assert gained.confidence_interval == pytest.approx((-1.9683, 7.9683), abs=1e-4)
    assert gained.replications_used == 3
    # 100, 200, 300 is the same spread times 50: 50 x 4.96833 = 248.4165,
    # and the lower end, 200 - 248.4165, stops at 0
    assert ranges.time_saved_s.confidence_interval == pytest.approx(
        (0.0, 200 + 248.4165), abs=1e-3
    )
    # Equal values give a real range of zero width
    assert ranges.time_lost_s.confidence_interval == (50.0, 50.0)


def test_time_ranges_stop_at_zero_but_connections_can_go_below():
    """Gained -1, 0, 4 and saved 0, 0, 300 both reach below 0 before the floor."""
    ranges = summary_ranges(
        [pair(-1, 0.0, 10.0), pair(0, 0.0, 10.0), pair(4, 300.0, 10.0)], 0.95
    )

    assert ranges.connections_gained.confidence_interval[0] < 0
    low, high = ranges.time_saved_s.confidence_interval
    # Mean 100, s = 173.205, half width 4.3027 x 100 = 430.27
    assert low == 0.0
    assert high == pytest.approx(530.27, abs=1e-2)


def test_a_replication_without_time_lost_is_left_out_of_that_range_only():
    ranges = summary_ranges([pair(2, 60.0, None), pair(4, 120.0, 30.0)], 0.95)

    assert ranges.connections_gained.replications_used == 2
    assert ranges.time_lost_s.replications_used == 1
    assert ranges.time_lost_s.mean == 30.0
    # One value gives a mean but no interval
    assert ranges.time_lost_s.confidence_interval is None


def test_no_replication_gives_no_mean():
    ranges = summary_ranges([pair(1, 10.0, None)], 0.95)

    assert ranges.time_lost_s.mean is None
    assert ranges.time_lost_s.replications_used == 0


def test_a_level_without_a_t_table_is_refused():
    with pytest.raises(ValueError, match="confidence_level"):
        summary_ranges([pair(1, 10.0, 5.0), pair(2, 20.0, 5.0)], 0.5)
