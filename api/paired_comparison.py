# AI contribution: 50% or more AI-generated
"""Each strategy's time to depart across R paired replications (#280).

A passenger's time to depart is the seconds from getting off the feeder train
(as timed in the no-holding run) to leaving on the connecting train; see
`api.passenger_split.time_to_depart`. Each replication gives one mean per
strategy over the same passengers as its paired difference D_r.

This module turns those per-replication means into what the paired comparison
endpoint reports for each strategy: an overall mean and a mean per 5-minute
bucket, each with the confidence interval from Mathematical Foundations
section 10 ("Confidence intervals and replication count"). These intervals
describe each strategy on its own. Whether holding helps is decided by the
interval on D_bar, which the paired comparison also reports.
"""

from collections import defaultdict
from collections.abc import Sequence
from statistics import fmean
from typing import Final, NamedTuple

from pydantic import BaseModel, ConfigDict, Field

from api.simulation_comparison import NO_HOLDING_STRATEGY
from api.simulation_replication import DEFAULT_CONFIDENCE_LEVEL, interval_statistics

# Width of the buckets passengers are grouped into by when they got off the
# feeder in the no-holding run: 5 minutes, the same as the Compare chart (#275)
BUCKET_S: Final = 300


class ReplicationTimes(NamedTuple):
    """One replication's mean time to depart as (holding, no holding) pairs.

    `overall` is None when no passenger could be compared, and then
    `buckets` is empty. A bucket appears only if it had passengers.
    """

    overall: tuple[float, float] | None
    # Bucket start (s from run start) -> (holding mean, no-holding mean)
    buckets: dict[int, tuple[float, float]]


class TimeBucket(BaseModel):
    """One strategy's mean time to depart for passengers in one 5-minute bucket."""

    model_config = ConfigDict(extra="forbid")

    start_s: int = Field(ge=0, description="Seconds from run start")
    end_s: int = Field(gt=0)
    replications_used: int = Field(
        ge=1, description="Replications with a passenger in this bucket"
    )
    mean_s: float = Field(
        description=(
            "Passengers still waiting when the run ends count the run end as "
            "their departure, so the last buckets before the run end are a "
            "lower bound"
        )
    )
    confidence_interval_s: tuple[float, float] | None = Field(
        description="Null when fewer than two replications have a passenger here"
    )


class StrategyResult(BaseModel):
    """One strategy's mean time to depart across replications, overall and by
    5-minute bucket."""

    model_config = ConfigDict(extra="forbid")

    strategy: str = Field(min_length=1)
    replications_used: int = Field(
        ge=0, description="Replications with at least one compared passenger"
    )
    mean_s: float | None = Field(
        description=(
            "Null when no replication had a compared passenger. A lower bound "
            "when some passengers are still waiting at the run end, which "
            "counts as their departure"
        )
    )
    confidence_interval_s: tuple[float, float] | None = Field(
        description="Null when fewer than two replications are used"
    )
    buckets: list[TimeBucket]


def bucket_means(
    rows: Sequence[tuple[float, float, float]],
) -> dict[int, tuple[float, float]]:
    """Mean time to depart per bucket from (alighting, Y_hold, Y_no_hold) rows.

    Buckets go by no-holding alighting time, the same for both strategies, so
    each bucket compares the same passengers.
    """
    buckets: defaultdict[int, list[tuple[float, float]]] = defaultdict(list)
    for alighting_s, holding_s, no_holding_s in rows:
        buckets[int(alighting_s // BUCKET_S) * BUCKET_S].append(
            (holding_s, no_holding_s)
        )
    return {
        start: (fmean(h for h, _ in pairs), fmean(n for _, n in pairs))
        for start, pairs in sorted(buckets.items())
    }


def _strategy_result(
    strategy: str,
    side: int,
    replications: Sequence[ReplicationTimes],
    confidence_level: float,
) -> StrategyResult:
    """Aggregate one side (0 = holding, 1 = no holding) of every replication."""
    overall = [r.overall[side] for r in replications if r.overall is not None]
    estimate = interval_statistics(overall, confidence_level)
    starts = sorted({start for r in replications for start in r.buckets})
    buckets = []
    for start in starts:
        # Only replications with passengers in this bucket have a value for it
        values = [r.buckets[start][side] for r in replications if start in r.buckets]
        bucket = interval_statistics(values, confidence_level)
        buckets.append(
            TimeBucket(
                start_s=start,
                end_s=start + BUCKET_S,
                replications_used=len(values),
                mean_s=bucket.mean_s,
                confidence_interval_s=bucket.confidence_interval_s,
            )
        )
    return StrategyResult(
        strategy=strategy,
        replications_used=len(overall),
        mean_s=estimate.mean_s,
        confidence_interval_s=estimate.confidence_interval_s,
        buckets=buckets,
    )


def strategy_results(
    holding_strategy: str,
    replications: Sequence[ReplicationTimes],
    confidence_level: float = DEFAULT_CONFIDENCE_LEVEL,
) -> tuple[StrategyResult, StrategyResult]:
    """The selected strategy's result, then the no-holding one.

    Both use the same replications overall and in every bucket, so the
    difference of their means is D_bar there (up to rounding). Raises
    ValueError for a confidence level with no t table.
    """
    return (
        _strategy_result(holding_strategy, 0, replications, confidence_level),
        _strategy_result(NO_HOLDING_STRATEGY, 1, replications, confidence_level),
    )
