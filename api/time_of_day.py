# AI contribution: 50% or more AI-generated
"""Compute passenger metrics for the service periods in US-6.6 (#301)."""

from bisect import bisect_right
from collections.abc import Sequence
from math import isfinite

from pydantic import BaseModel

from api.passenger_metrics import PassengerMetrics, compute_passenger_metrics
from api.passenger_outcomes import PassengerOutcome
from simulator.timetable import BAND_STARTS_S, TIME_BANDS

TIME_OF_DAY_BAND_PATTERN = rf"^(?:{'|'.join(TIME_BANDS)})$"


class TimeOfDayBandMetrics(BaseModel):
    """One service period with inclusive start and exclusive end in clock seconds.

    The final period has no upper bound so the service day can extend past
    midnight. Empty periods carry the same zero counts and null averages used
    for an empty run.
    """

    band: str
    start_clock_s: int
    end_clock_s: int | None
    passenger_metrics: PassengerMetrics


def compute_time_of_day_metrics(
    outcomes: Sequence[PassengerOutcome], *, start_clock_s: float
) -> list[TimeOfDayBandMetrics]:
    """Return every timetable band in service-day order, including empty bands.

    Add the run's start clock (seconds from local midnight) to each passenger's
    run-relative feeder alighting time. This assigns even passengers who are
    still walking to the period when their transfer began. Invalid clock or
    alighting seconds raise ValueError.
    """
    if not isfinite(start_clock_s) or start_clock_s < 0:
        raise ValueError("start_clock_s must be finite and non-negative")

    buckets: list[list[PassengerOutcome]] = [[] for _ in TIME_BANDS]
    for outcome in outcomes:
        clock_s = start_clock_s + outcome.alighting_s
        if not isfinite(clock_s) or outcome.alighting_s < 0:
            raise ValueError("alighting_s must give a finite, non-negative clock time")
        # A boundary belongs to the new band. Times past 24:00 stay in late.
        buckets[bisect_right(BAND_STARTS_S, clock_s)].append(outcome)

    return [
        TimeOfDayBandMetrics(
            band=band,
            start_clock_s=start,
            end_clock_s=end,
            passenger_metrics=compute_passenger_metrics(bucket),
        )
        for band, start, end, bucket in zip(
            TIME_BANDS,
            (0, *BAND_STARTS_S),
            (*BAND_STARTS_S, None),
            buckets,
            strict=True,
        )
    ]
