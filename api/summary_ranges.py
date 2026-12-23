# AI contribution: 50% or more AI-generated
"""Confidence ranges for the summary board's headline numbers (US-12.1, #476).

Each paired replication gives one summary (`api.simulation_summary`), and each
headline number gets the interval from Mathematical Foundations section 10
over those replications, `Y_bar ± t_{alpha/2, R-1} · s / sqrt(R)`. Connections
gained is already holding minus no holding within one replication, so its
interval is the paired one; time saved and time lost come from the same pairs.
A replication whose time lost was not recorded is left out of that range only.
Time saved and time lost are never negative, so their lower ends stop at 0.
"""

from collections.abc import Sequence

from pydantic import BaseModel, ConfigDict, Field

from api.simulation_replication import interval_statistics
from api.simulation_summary import SimulationSummary


class SummaryRange(BaseModel):
    """Mean and confidence interval of one headline number over replications."""

    model_config = ConfigDict(extra="forbid")

    mean: float | None = Field(description="Null when no replication has a value")
    confidence_interval: tuple[float, float] | None = Field(
        description="Null with fewer than two replications"
    )
    replications_used: int = Field(ge=0)


class SummaryRanges(BaseModel):
    """The ranges of the board's headline, time saved and time lost."""

    model_config = ConfigDict(extra="forbid")

    connections_gained: SummaryRange
    time_saved_s: SummaryRange = Field(description="In passenger-seconds")
    time_lost_s: SummaryRange = Field(description="In passenger-seconds")


def _range(
    values: Sequence[float], confidence_level: float, *, floor: float | None = None
) -> SummaryRange:
    """Section 10's interval for one number; raises for a level with no table."""
    estimate = interval_statistics(values, confidence_level)
    interval = estimate.confidence_interval_s
    if interval is not None and floor is not None:
        interval = (max(interval[0], floor), interval[1])
    return SummaryRange(
        mean=estimate.mean_s,
        confidence_interval=interval,
        replications_used=len(values),
    )


def summary_ranges(
    summaries: Sequence[SimulationSummary], confidence_level: float
) -> SummaryRanges:
    """Ranges over one summary per paired replication."""
    lost = [s.time_lost_s for s in summaries if s.time_lost_s is not None]
    return SummaryRanges(
        connections_gained=_range(
            [s.connections_gained for s in summaries], confidence_level
        ),
        time_saved_s=_range(
            [s.time_saved_s for s in summaries], confidence_level, floor=0.0
        ),
        time_lost_s=_range(lost, confidence_level, floor=0.0),
    )
