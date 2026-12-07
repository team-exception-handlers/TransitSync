# AI contribution: 50% or more AI-generated
"""Completed-transfer distributions for the API results view.

fixed 30-second bins over ten minutes, with longer observed transfers
retained in the median and P95.
"""

from collections.abc import Sequence
from math import isfinite

import numpy as np
from pydantic import BaseModel, Field

from api.passenger_outcomes import PassengerOutcome

BIN_EDGES_S = tuple(range(0, 601, 30))


class ConnectionTimeBin(BaseModel):
    """Passenger count within a seconds range; only the last upper edge is closed."""

    lower_s: float = Field(ge=0, allow_inf_nan=False)
    upper_s: float = Field(gt=0, allow_inf_nan=False)
    count: int = Field(ge=0)


class ConnectionTimeDistribution(BaseModel):
    """Completed-transfer counts and unrounded percentiles, all times in seconds.

    Overflow means strictly above the last bin edge. Incomplete passengers
    have no observed boarding duration and do not contribute to percentiles.
    """

    bins: list[ConnectionTimeBin]
    observed_count: int = Field(ge=0)
    incomplete_count: int = Field(ge=0)
    overflow_count: int = Field(ge=0)
    median_s: float | None = Field(ge=0, allow_inf_nan=False)
    p95_s: float | None = Field(ge=0, allow_inf_nan=False)


def observed_connection_times(outcomes: Sequence[PassengerOutcome]) -> list[float]:
    """Extract recorded transfer seconds, including later-boarded missed transfers.

    Missing durations are incomplete observations. Raise ValueError for
    negative or non-finite recorded durations rather than silently hiding them.
    """
    times = []
    for outcome in outcomes:
        value = outcome.transfer_time_s
        if value is None:
            continue
        if not isfinite(value) or value < 0:
            raise ValueError("transfer_time_s must be finite and non-negative")
        times.append(value)
    return times


def compute_connection_time_distribution(
    outcomes: Sequence[PassengerOutcome],
) -> ConnectionTimeDistribution:
    """Return fixed-bin counts and linear P50/P95 from observed transfer seconds.

    Unknown times are excluded, while values above 600 seconds remain in
    percentiles. Empty samples have null percentiles. Invalid times raise
    ValueError. Input outcomes are never modified.
    """
    times = observed_connection_times(outcomes)
    counts, _ = np.histogram(times, bins=BIN_EDGES_S)
    median_s = None
    p95_s = None
    if times:
        percentiles = np.percentile(times, [50, 95], method="linear")
        median_s = float(percentiles[0])
        p95_s = float(percentiles[1])
    return ConnectionTimeDistribution(
        bins=[
            ConnectionTimeBin(lower_s=lower, upper_s=upper, count=int(count))
            for lower, upper, count in zip(
                BIN_EDGES_S[:-1], BIN_EDGES_S[1:], counts, strict=True
            )
        ],
        observed_count=len(times),
        incomplete_count=len(outcomes) - len(times),
        overflow_count=sum(value > BIN_EDGES_S[-1] for value in times),
        median_s=median_s,
        p95_s=p95_s,
    )
