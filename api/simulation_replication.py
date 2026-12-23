# AI contribution: 50% or more AI-generated
"""Run R paired replications of a scenario's holding vs. no-holding strategies.

Implements US-6.2 (#438) from the Mathematical Foundations wiki page:
section 9 ("Common random numbers") and section 10 ("Confidence intervals
and replication count"). Later mentions of a section refer to that page.
Replication r of both runs shares its random scenario: one
`numpy.random.SeedSequence` is spawned into R child sequences and child r's
seed becomes `master_seed` for both the holding and no-holding run of
replication r (common random numbers, section 9).

Only a per-replication summary is kept: the paired difference `D_r`
(section 9) over matched passengers, the passenger split used to compute it,
and each strategy's mean time to depart over the same passengers. Replication
runs skip the shared run cache, so a replication request never evicts a run
someone has open, and no event log is kept past each run's own temporary
directory.
"""

from __future__ import annotations

import math
from collections.abc import Sequence
from dataclasses import dataclass
from statistics import NormalDist, fmean, stdev
from typing import Final, NamedTuple

import numpy as np
from pydantic import BaseModel, ConfigDict, Field

from api.passenger_outcomes import match_passengers
from api.passenger_split import (
    PassengerRow,
    PassengerSplit,
    outcome_difference,
    passenger_row,
    split_passengers,
    time_to_depart_means,
)
from api.run_length import FULL_DAY_DURATION_S
from api.run_limits import check_simulated_hours
from api.simulation_comparison import paired_requests
from api.simulation_run import SimulationRunRequest, SimulationRunService
from api.simulation_summary import SimulationSummary, summarize_pair
from api.station_view import SimulationRunResponse

# SeedSequence.generate_state draws unsigned 32-bit words; one word is plenty
# of entropy for a run seed and keeps master_seed within a normal int range.
_SEED_DTYPE: Final = np.uint32

# The Security wiki's "simulation hours x replications cap", so one request
# cannot start unbounded runs. It also sizes the t table below.
MAX_REPLICATIONS: Final = 50

# Section 10's interval defaults to 95% (#279 lets a request pick 90 or 99%).
DEFAULT_CONFIDENCE_LEVEL: Final = 0.95

# Exact two-sided t values for df = 1 to MAX_REPLICATIONS - 1 at each level a
# request may choose, from the t distribution's closed form for whole-number
# df, checked against a t table. Series approximations are 4% to 17% low at
# df = 2 (too narrow an interval), and SciPy is not a project dependency.
_T_CRITICAL: Final[dict[float, tuple[float, ...]]] = {
    0.90: (
        6.3138, 2.9200, 2.3534, 2.1318, 2.0150, 1.9432, 1.8946, 1.8595, 1.8331,
        1.8125, 1.7959, 1.7823, 1.7709, 1.7613, 1.7531, 1.7459, 1.7396, 1.7341,
        1.7291, 1.7247, 1.7207, 1.7171, 1.7139, 1.7109, 1.7081, 1.7056, 1.7033,
        1.7011, 1.6991, 1.6973, 1.6955, 1.6939, 1.6924, 1.6909, 1.6896, 1.6883,
        1.6871, 1.6860, 1.6849, 1.6839, 1.6829, 1.6820, 1.6811, 1.6802, 1.6794,
        1.6787, 1.6779, 1.6772, 1.6766,
    ),
    0.95: (
        12.7062, 4.3027, 3.1824, 2.7764, 2.5706, 2.4469, 2.3646, 2.3060, 2.2622,
        2.2281, 2.2010, 2.1788, 2.1604, 2.1448, 2.1314, 2.1199, 2.1098, 2.1009,
        2.0930, 2.0860, 2.0796, 2.0739, 2.0687, 2.0639, 2.0595, 2.0555, 2.0518,
        2.0484, 2.0452, 2.0423, 2.0395, 2.0369, 2.0345, 2.0322, 2.0301, 2.0281,
        2.0262, 2.0244, 2.0227, 2.0211, 2.0195, 2.0181, 2.0167, 2.0154, 2.0141,
        2.0129, 2.0117, 2.0106, 2.0096,
    ),
    0.99: (
        63.6567, 9.9248, 5.8409, 4.6041, 4.0321, 3.7074, 3.4995, 3.3554, 3.2498,
        3.1693, 3.1058, 3.0545, 3.0123, 2.9768, 2.9467, 2.9208, 2.8982, 2.8784,
        2.8609, 2.8453, 2.8314, 2.8188, 2.8073, 2.7969, 2.7874, 2.7787, 2.7707,
        2.7633, 2.7564, 2.7500, 2.7440, 2.7385, 2.7333, 2.7284, 2.7238, 2.7195,
        2.7154, 2.7116, 2.7079, 2.7045, 2.7012, 2.6981, 2.6951, 2.6923, 2.6896,
        2.6870, 2.6846, 2.6822, 2.6800,
    ),
}  # fmt: skip

# The levels a request may ask for: only those with an exact table above.
CONFIDENCE_LEVELS: Final = tuple(_T_CRITICAL)

# Section 10's delta and power for the replication count (#439). The 2 s
# smallest difference worth detecting is the team's judgement call from the
# pilot; a request can change it. 80% is the usual planning power.
DEFAULT_DETECTABLE_DIFFERENCE_S: Final = 2.0
PLANNING_POWER: Final = 0.8


class ReplicationSummary(BaseModel):
    """What one replication keeps: its seed, D_r, the split it came from, and
    each strategy's mean time to depart over the same passengers.

    `mean_difference_s` is the mean of every matched passenger's
    `Y_hold - Y_no_hold` (section 9); it is `None` when no passenger could be
    matched in that replication.
    """

    model_config = ConfigDict(extra="forbid")

    replication: int = Field(ge=0)
    seed: int = Field(ge=0)
    matched_passengers: int = Field(ge=0)
    mean_difference_s: float | None
    # Mean time to depart over the same passengers as D_r, so the two differ
    # by D_r (#280); None whenever mean_difference_s is
    holding_mean_s: float | None = Field(
        description="Mean seconds from alighting in the no-holding run to "
        "leaving on the connecting train, with the selected strategy. Null "
        "when no passenger could be compared"
    )
    no_holding_mean_s: float | None = Field(
        description="The same mean without holding. Only transferring "
        "passengers count; the cost to riders already on board is US-12.1"
    )
    passenger_split: PassengerSplit


class ReplicationStatistics(BaseModel):
    """Section 10 point estimate and confidence interval for `D_bar`."""

    model_config = ConfigDict(extra="forbid")

    replications: int = Field(ge=1)
    # Replications with a D_r value; section 10 reports the number used
    replications_used: int = Field(ge=0)
    mean_difference_s: float | None
    sample_std_s: float | None
    standard_error_s: float | None
    confidence_level: float = Field(gt=0, lt=1)
    confidence_interval_s: tuple[float, float] | None
    # Section 10's planning count for detecting this delta (#439); None when
    # the replications give no spread to plan from (see replication_statistics)
    detectable_difference_s: float = Field(gt=0)
    required_replications: int | None = Field(ge=1)


class ReplicationComparisonResponse(BaseModel):
    """R paired replications of one connection, strategy and seed."""

    model_config = ConfigDict(extra="forbid")

    connection_id: str
    holding_strategy: str = Field(min_length=1)
    base_seed: int = Field(ge=0)
    summaries: list[ReplicationSummary]
    statistics: ReplicationStatistics


def required_replications(
    sigma_d: float,
    delta: float,
    *,
    alpha: float = 0.05,
    power: float = 0.8,
) -> int:
    """Section 10's planning formula: replications to detect a `delta` effect.

    `sigma_d` is a pilot estimate of the paired differences' standard
    deviation (`ReplicationStatistics.sample_std_s` from a short pilot run of
    `run_replications`). `delta` is the smallest paired-difference mean the
    project wants the full run to be able to detect; it is a project
    judgement call, not something this function derives.

    Returns `ceil(((z_{1-alpha/2} + z_{1-beta}) * sigma_d / delta) ** 2)`
    with power = 1 - beta. Section 10 calls this a simplified planning formula
    (≈): it uses normal quantiles while the result is tested with a t
    interval, so for small R it comes out short of the target power (about
    72% instead of 80% at R = 11 for the pilot's sigma_d = 2.345, delta = 2).
    Treat it as a lower bound.
    """
    if (
        not isinstance(sigma_d, (int, float))
        or isinstance(sigma_d, bool)
        or sigma_d <= 0
    ):
        raise ValueError(f"sigma_d must be a positive number, got {sigma_d!r}")
    if not isinstance(delta, (int, float)) or isinstance(delta, bool) or delta <= 0:
        raise ValueError(f"delta must be a positive number, got {delta!r}")
    if not 0 < alpha < 1:
        raise ValueError(f"alpha must be between 0 and 1, got {alpha!r}")
    if not 0 < power < 1:
        raise ValueError(f"power must be between 0 and 1, got {power!r}")
    standard_normal = NormalDist()
    z_alpha = standard_normal.inv_cdf(1 - alpha / 2)
    z_power = standard_normal.inv_cdf(power)
    return math.ceil(((z_alpha + z_power) * sigma_d / delta) ** 2)


def spawn_seeds(master_seed: int, replications: int) -> list[int]:
    """Return `replications` seeds spawned from one `SeedSequence(master_seed)`.

    Spawning (rather than e.g. `master_seed + r`) gives each replication an
    independent, well-mixed stream per numpy's own guidance, while still being
    fully determined by `master_seed` and the replication count.
    """
    if (
        isinstance(master_seed, bool)
        or not isinstance(master_seed, int)
        or master_seed < 0
    ):
        raise ValueError(
            f"master_seed must be a non-negative integer, got {master_seed!r}"
        )
    if (
        isinstance(replications, bool)
        or not isinstance(replications, int)
        or replications < 1
    ):
        raise ValueError(
            f"replications must be a positive integer, got {replications!r}"
        )
    parent = np.random.SeedSequence(master_seed)
    children = parent.spawn(replications)
    return [int(child.generate_state(1, dtype=_SEED_DTYPE)[0]) for child in children]


def _base_request(
    request: SimulationRunRequest, *, master_seed: int | None = None
) -> SimulationRunRequest:
    """Re-validate as the base request, dropping any subclass-only fields.

    request may be a ReplicationRequest, which adds replications; pairing
    (SimulationRunRequest(extra="forbid")) rejects any field it does not
    define, so every route into it goes through here first.
    """
    base_fields = {
        name: value
        for name, value in request.model_dump().items()
        if name in SimulationRunRequest.model_fields
        and name != "master_seed"
        # Dropped when unset, like the original request: re-adding it as
        # an explicit None would trip the adaptive-only validator, which
        # checks whether the field was supplied at all.
        and not (name == "irregularity_threshold" and value is None)
    }
    if master_seed is not None:
        base_fields["master_seed"] = master_seed
    return SimulationRunRequest.model_validate(base_fields)


def check_pair(
    holding: SimulationRunResponse,
    no_holding: SimulationRunResponse,
    seed: int,
    connection_id: str,
) -> None:
    """Raise ValueError unless the two runs are one replication's pair.

    Section 9 compares runs that share a seed, a connection and a length;
    anything else means the runs were mixed up, and the route reports a 500.
    Their passengers may differ (a hold can push a feeder past the run end),
    so those are counted in `PassengerSplit.not_compared`, not rejected.
    """
    if holding.seed != seed or no_holding.seed != seed:
        raise ValueError(
            f"replication runs used seeds {holding.seed} and {no_holding.seed}, "
            f"not {seed}"
        )
    if holding.duration_s != no_holding.duration_s:
        raise ValueError(
            f"replication runs last {holding.duration_s} s and "
            f"{no_holding.duration_s} s"
        )
    outcomes = [*holding.passenger_outcomes, *no_holding.passenger_outcomes]
    others = {outcome.connection_id for outcome in outcomes} - {connection_id}
    if others:
        raise ValueError(f"replication runs include connections {sorted(others)}")


class ReplicationRun(NamedTuple):
    """One replication's summary and what the paired comparison also needs."""

    summary: ReplicationSummary
    # Each passenger in both runs; those who left in neither are not in D_r
    rows: list[PassengerRow]
    # Local clock time the runs start at, so times can be shown as clock times
    start_clock_s: float
    # The summary board's numbers for this pair, for their ranges (#476)
    headline: SimulationSummary


def _replication_run(
    service: SimulationRunService,
    request: SimulationRunRequest,
    replication: int,
    seed: int,
) -> ReplicationRun:
    """Run the holding and no-holding pair for one replication and summarize it.

    Both runs skip the shared cache: it holds only `MAX_CACHED_RUNS` full
    responses, so caching 2R replication runs would evict the runs users
    have open. Only the returned values outlive this call.
    """
    seeded_request = _base_request(request, master_seed=seed)
    holding_request, baseline_request = paired_requests(seeded_request)
    holding = service.run_without_cache(holding_request)
    no_holding = service.run_without_cache(baseline_request)
    check_pair(holding, no_holding, seed, request.connection_id)
    matched = match_passengers(
        holding.passenger_outcomes, no_holding.passenger_outcomes
    )
    duration_s = holding.duration_s
    differences = [
        difference
        for passenger in matched
        if (difference := outcome_difference(passenger, duration_s)) is not None
    ]
    rows = [
        row
        for passenger in matched
        if (row := passenger_row(passenger, duration_s)) is not None
    ]
    means = time_to_depart_means(matched, duration_s)
    summary = ReplicationSummary(
        replication=replication,
        seed=seed,
        matched_passengers=len(differences),
        mean_difference_s=fmean(differences) if differences else None,
        holding_mean_s=means.holding_mean_s if means else None,
        no_holding_mean_s=means.no_holding_mean_s if means else None,
        passenger_split=split_passengers(matched, duration_s),
    )
    headline = summarize_pair(holding, no_holding, matched, duration_s)
    return ReplicationRun(summary, rows, holding.start_clock_s, headline)


@dataclass(frozen=True)
class IntervalEstimate:
    """Mean, sample SD, standard error and CI of one sample (section 10)."""

    mean_s: float | None
    sample_std_s: float | None = None
    standard_error_s: float | None = None
    confidence_interval_s: tuple[float, float] | None = None


def interval_statistics(
    values: Sequence[float],
    confidence_level: float = DEFAULT_CONFIDENCE_LEVEL,
) -> IntervalEstimate:
    """Mathematical Foundations section 10's confidence interval for a mean,
    `Y_bar ± t_{alpha/2, R-1} · s / sqrt(R)`.

    Shared by `D_bar` and each strategy's mean, so every reported interval
    uses the same exact t table. Needs 2 or more values (fewer give only the
    mean) and at most MAX_REPLICATIONS, one per replication. Raises
    ValueError for a level with no table.
    """
    if confidence_level not in _T_CRITICAL:
        raise ValueError(
            f"confidence_level must be one of {CONFIDENCE_LEVELS}, "
            f"got {confidence_level!r}"
        )
    if len(values) < 2:
        return IntervalEstimate(mean_s=values[0] if values else None)
    mean = fmean(values)
    sample_std = stdev(values)  # divides by n - 1, as section 10 requires
    standard_error = sample_std / math.sqrt(len(values))
    # The table starts at df = 1, so R values sit at index R - 2
    half_width = _T_CRITICAL[confidence_level][len(values) - 2] * standard_error
    return IntervalEstimate(
        mean_s=mean,
        sample_std_s=sample_std,
        standard_error_s=standard_error,
        confidence_interval_s=(mean - half_width, mean + half_width),
    )


def replication_statistics(
    mean_differences: Sequence[float | None],
    confidence_level: float = DEFAULT_CONFIDENCE_LEVEL,
    detectable_difference_s: float = DEFAULT_DETECTABLE_DIFFERENCE_S,
) -> ReplicationStatistics:
    """Section 10: mean, sample standard deviation and CI of `D_bar`.

    Takes each replication's `D_r`; a replication with no matched passenger
    (`None`) counts toward `replications` but not `replications_used`, which
    is the R the estimate uses. Raises ValueError for a level with no table.

    The replication count needs a spread to plan from: with fewer than two
    D_r values, or all of them equal (no hold ever happened, say), it is None.
    """
    values = [value for value in mean_differences if value is not None]
    estimate = interval_statistics(values, confidence_level)
    required = None
    if estimate.sample_std_s is not None and estimate.sample_std_s > 0:
        required = required_replications(
            estimate.sample_std_s,
            detectable_difference_s,
            alpha=1 - confidence_level,
            power=PLANNING_POWER,
        )
    return ReplicationStatistics(
        replications=len(mean_differences),
        replications_used=len(values),
        detectable_difference_s=detectable_difference_s,
        required_replications=required,
        mean_difference_s=estimate.mean_s,
        sample_std_s=estimate.sample_std_s,
        standard_error_s=estimate.standard_error_s,
        confidence_level=confidence_level,
        confidence_interval_s=estimate.confidence_interval_s,
    )


def run_replication_pairs(
    service: SimulationRunService, request: SimulationRunRequest, replications: int
) -> tuple[int, list[ReplicationRun]]:
    """Run `replications` paired replications; return the base seed and each run.

    Replication r's holding and no-holding run share a seed spawned from
    `SeedSequence(request.master_seed)` (section 9), so they share the same
    random scenario; different replications use different seeds. Only each
    replication's summary and passenger rows are kept, never its event log.

    Raises `UnknownConnectionError` for an unknown connection and
    `SimulatedHoursError` when the request passes the simulated-hours cap,
    both before any run starts; simulator and file errors propagate.
    """
    scenario = service.starting_conditions(request.connection_id)
    run_duration_s = (
        FULL_DAY_DURATION_S if request.run_length == "full_day" else scenario.duration_s
    )
    check_simulated_hours(replications, run_duration_s)
    # A request with no master_seed override runs from the committed
    # scenario's own seed, so a plain replication run without one still
    # reproduces what /simulation/comparison would do at replication 0.
    base_seed = request.master_seed
    if base_seed is None:
        base_seed = scenario.master_seed
    seeds = spawn_seeds(base_seed, replications)
    return base_seed, [
        _replication_run(service, request, replication, seed)
        for replication, seed in enumerate(seeds)
    ]


def replication_comparison(
    request: SimulationRunRequest,
    base_seed: int,
    summaries: list[ReplicationSummary],
    confidence_level: float = DEFAULT_CONFIDENCE_LEVEL,
    detectable_difference_s: float = DEFAULT_DETECTABLE_DIFFERENCE_S,
) -> ReplicationComparisonResponse:
    """The replication comparison for these summaries, with D_bar's statistics.

    The paired comparison response extends it, so both routes report the
    same values for the same request.
    """
    holding_request, _ = paired_requests(_base_request(request))
    return ReplicationComparisonResponse(
        connection_id=request.connection_id,
        holding_strategy=holding_request.strategy,
        base_seed=base_seed,
        summaries=summaries,
        statistics=replication_statistics(
            [summary.mean_difference_s for summary in summaries],
            confidence_level,
            detectable_difference_s,
        ),
    )


def run_replications(
    service: SimulationRunService,
    request: SimulationRunRequest,
    replications: int,
    *,
    confidence_level: float = DEFAULT_CONFIDENCE_LEVEL,
    detectable_difference_s: float = DEFAULT_DETECTABLE_DIFFERENCE_S,
) -> ReplicationComparisonResponse:
    """Run `replications` paired replications and return their summaries.

    See `run_replication_pairs` for how they are seeded and what it raises.
    """
    base_seed, runs = run_replication_pairs(service, request, replications)
    return replication_comparison(
        request,
        base_seed,
        [run.summary for run in runs],
        confidence_level,
        detectable_difference_s,
    )
