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

Each bucket also counts the passengers the run end cut short (#545), so a lower
mean in the last buckets is not read as a real drop. The response also carries
the summary board's ranges from the same replications (#476).
"""

from collections import defaultdict
from collections.abc import Sequence
from statistics import fmean
from typing import Final, Literal, NamedTuple

from pydantic import BaseModel, ConfigDict, Field

from api.passenger_split import PassengerRow
from api.simulation_comparison import NO_HOLDING_STRATEGY
from api.simulation_replication import (
    DEFAULT_CONFIDENCE_LEVEL,
    DEFAULT_DETECTABLE_DIFFERENCE_S,
    ReplicationComparisonResponse,
    ReplicationRun,
    interval_statistics,
    replication_comparison,
    run_replication_pairs,
)
from api.simulation_run import SimulationRunRequest, SimulationRunService
from api.summary_ranges import SummaryRanges, summary_ranges

# Width of the buckets passengers are grouped into by when they got off the
# feeder in the no-holding run: 5 minutes, the same as the Compare chart (#275)
BUCKET_S: Final = 300


class BucketSummary(NamedTuple):
    """One replication's passengers who got off in one 5-minute bucket.

    Pairs are (holding, no holding).
    """

    # Mean time to depart in seconds, or None when nobody left in either run
    means: tuple[float, float] | None
    # Left in the other run only, so the run end is their departure in the mean
    capped: tuple[int, int]
    # Left in neither run, so they are in no mean
    left_out: int
    # Everyone in the bucket, so the counts above can be read as a share
    passengers: int


class ReplicationTimes(NamedTuple):
    """One replication's mean time to depart as (holding, no holding) pairs.

    `overall` is None when no passenger could be compared, and then no bucket
    has means. A bucket appears only if it had passengers.
    """

    overall: tuple[float, float] | None
    # Bucket start (s from run start) -> its means and counts
    buckets: dict[int, BucketSummary]


class TimeBucket(BaseModel):
    """One strategy's mean time to depart for passengers in one 5-minute bucket."""

    model_config = ConfigDict(extra="forbid")

    start_s: int = Field(ge=0, description="Seconds from run start")
    end_s: int = Field(gt=0)
    replications_used: int = Field(
        ge=0,
        description="Replications where a passenger in this bucket left in "
        "at least one run",
    )
    mean_s: float | None = Field(
        description=(
            "Over the passengers who left in at least one run, and null when "
            "nobody here did. It can read too low when capped_passengers or "
            "left_out_passengers is above 0"
        )
    )
    confidence_interval_s: tuple[float, float] | None = Field(
        description="Null when fewer than two replications have a mean here"
    )
    capped_passengers: int = Field(
        ge=0,
        description="Passengers who had not left by the run end with this "
        "strategy but did with the other, so the run end counts as their "
        "departure in mean_s. A total over all replications",
    )
    left_out_passengers: int = Field(
        ge=0,
        description="Passengers who had not left by the run end with either "
        "strategy, so they are not in mean_s. A total over all replications, "
        "the same for both strategies",
    )
    passengers: int = Field(
        ge=1,
        description="Everyone in this bucket, whether or not they left. A total "
        "over all replications, the same for both strategies",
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
            "Null when no replication had a compared passenger. It can read too "
            "low when a bucket has capped_passengers or left_out_passengers"
        )
    )
    confidence_interval_s: tuple[float, float] | None = Field(
        description="Null when fewer than two replications are used"
    )
    buckets: list[TimeBucket]


def _summarize_bucket(rows: Sequence[PassengerRow]) -> BucketSummary:
    """Average the passengers who left in a run, and count those cut short."""
    times = [row.times_s for row in rows if row.times_s is not None]
    means = None
    if times:
        means = (fmean(h for h, _ in times), fmean(n for _, n in times))
    return BucketSummary(
        means=means,
        capped=(
            sum(r.left_without_holding and not r.left_with_holding for r in rows),
            sum(r.left_with_holding and not r.left_without_holding for r in rows),
        ),
        left_out=len(rows) - len(times),
        passengers=len(rows),
    )


def summarize_buckets(rows: Sequence[PassengerRow]) -> dict[int, BucketSummary]:
    """One replication's means and counts per 5-minute bucket.

    Buckets go by no-holding alighting time, the same for both strategies, so
    each bucket compares the same passengers.
    """
    buckets: defaultdict[int, list[PassengerRow]] = defaultdict(list)
    for row in rows:
        buckets[int(row.alighting_s // BUCKET_S) * BUCKET_S].append(row)
    return {
        start: _summarize_bucket(bucket) for start, bucket in sorted(buckets.items())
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
        # Counts cover every replication here, including those without a mean
        here = [r.buckets[start] for r in replications if start in r.buckets]
        values = [seen.means[side] for seen in here if seen.means is not None]
        bucket = interval_statistics(values, confidence_level)
        buckets.append(
            TimeBucket(
                start_s=start,
                end_s=start + BUCKET_S,
                replications_used=len(values),
                mean_s=bucket.mean_s,
                confidence_interval_s=bucket.confidence_interval_s,
                capped_passengers=sum(seen.capped[side] for seen in here),
                left_out_passengers=sum(seen.left_out for seen in here),
                passengers=sum(seen.passengers for seen in here),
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


class PairedComparisonResponse(ReplicationComparisonResponse):
    """The replication comparison plus each strategy's own time to depart.

    `summaries` and `statistics` (the paired difference D_bar and its
    interval) are what `/simulation/replication-comparison` returns for the
    same request.
    """

    metric: Literal["time_to_depart_s"] = Field(
        default="time_to_depart_s",
        description="What holding and no_holding measure: seconds from getting "
        "off the feeder (as timed without holding) to leaving on the connecting "
        "train, for transferring passengers only. The cost to riders already on "
        "board is US-12.1",
    )
    start_clock_s: float = Field(
        ge=0, description="Local clock time of run start, to label bucket times"
    )
    holding: StrategyResult
    no_holding: StrategyResult
    summary_ranges: SummaryRanges = Field(
        description="Connections gained, time saved and time lost over the "
        "same replications, for the summary board (US-12.1)"
    )


def _replication_times(run: ReplicationRun) -> ReplicationTimes:
    """One replication's overall means and buckets for `strategy_results`."""
    holding_s, no_holding_s = run.summary.holding_mean_s, run.summary.no_holding_mean_s
    overall = None
    if holding_s is not None and no_holding_s is not None:
        overall = (holding_s, no_holding_s)
    return ReplicationTimes(overall=overall, buckets=summarize_buckets(run.rows))


def run_paired_comparison(
    service: SimulationRunService,
    request: SimulationRunRequest,
    replications: int,
    *,
    confidence_level: float = DEFAULT_CONFIDENCE_LEVEL,
    detectable_difference_s: float = DEFAULT_DETECTABLE_DIFFERENCE_S,
) -> PairedComparisonResponse:
    """Run R paired replications and report both strategies and their difference.

    A Facade over the replication runner and the aggregation above, so the
    route makes one call. Raises what `run_replication_pairs` raises.
    """
    base_seed, runs = run_replication_pairs(service, request, replications)
    comparison = replication_comparison(
        request,
        base_seed,
        [run.summary for run in runs],
        confidence_level,
        detectable_difference_s,
    )
    holding, no_holding = strategy_results(
        comparison.holding_strategy,
        [_replication_times(run) for run in runs],
        confidence_level,
    )
    return PairedComparisonResponse(
        **dict(comparison),
        # Every replication's runs share one scenario window, so its start
        start_clock_s=runs[0].start_clock_s,
        holding=holding,
        no_holding=no_holding,
        summary_ranges=summary_ranges([run.headline for run in runs], confidence_level),
    )
