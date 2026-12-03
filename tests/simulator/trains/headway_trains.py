# AI contribution: 50% or more AI-generated
"""Test helper: trains dispatched at a fixed headway along a short route.

The app builds trains from the published timetable (``_build_trains`` in
``api/simulation_run.py``) and re-times a line with
``simulator.trains.frequency.retime_line``. These tests only need a few evenly
spaced trains, so this helper builds them directly instead of keeping a
headway generator in ``simulator/`` that the app never uses.
"""

from collections.abc import Sequence

import numpy as np

from simulator.trains.spacing import perturb_dispatch_times
from simulator.trains.train import ScheduledStop, Train


def headway_trains(
    start_s: float,
    end_s: float,
    headway_s: float,
    route: Sequence[ScheduledStop],
    capacity: int,
    line_id: str,
    *,
    irregularity_level: float = 0.0,
    rng: np.random.Generator | None = None,
) -> list[Train]:
    """One train every ``headway_s`` from ``start_s`` to ``end_s`` inclusive.

    ``route`` holds offsets from each train's first departure. A non-zero
    ``irregularity_level`` perturbs the dispatch times with ``rng``, as the
    uneven-headways disruption does.
    """
    count = int((end_s - start_s) // headway_s) + 1
    departures = [start_s + index * headway_s for index in range(count)]
    departures = perturb_dispatch_times(departures, irregularity_level, rng)
    return [
        Train(
            id=f"{line_id}_{index:04d}",
            capacity=capacity,
            schedule=tuple(
                ScheduledStop(
                    stop.station_id,
                    stop.platform_id,
                    start + stop.arrival_s,
                    start + stop.departure_s,
                )
                for stop in route
            ),
            line_id=line_id,
        )
        for index, start in enumerate(departures, start=1)
    ]
