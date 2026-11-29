# AI contribution: 50% or more AI-generated
"""Run R paired replications of a scenario's holding vs. no-holding strategies.

Implements US-6.2 (#438) from Mathematical Foundations sections 9 and 10.
Replication r of both runs shares its random scenario: one
`numpy.random.SeedSequence` is spawned into R child sequences and child r's
seed becomes `master_seed` for both the holding and no-holding run of
replication r (common random numbers, section 9).

Only a per-replication summary is kept: the paired difference `D_r`
(section 9) over matched passengers, and the passenger split used to compute
it. No event log, manifest or decision audit is kept past each run's own
temporary directory (`SimulationRunService.run` already discards those),
so repeating this for many replications keeps the cache small.
"""

from __future__ import annotations

import math
from statistics import NormalDist, fmean, pstdev
from typing import Final

import numpy as np
from pydantic import BaseModel, ConfigDict, Field

from api.passenger_outcomes import match_passengers
from api.passenger_split import PassengerSplit, outcome_difference, split_passengers
from api.simulation_comparison import paired_requests
from api.simulation_run import SimulationRunRequest, SimulationRunService

# SeedSequence.generate_state draws unsigned 32-bit words; one word is plenty
# of entropy for a run seed and keeps master_seed within a normal int range.
_SEED_DTYPE: Final = np.uint32

_STANDARD_NORMAL = NormalDist()


class ReplicationSummary(BaseModel):
    """What one replication keeps: its seed, D_r, and the split it came from.

    `mean_difference_s` is the mean of every matched passenger's
    `Y_hold - Y_no_hold` (section 9); it is `None` when no passenger could be
    matched in that replication.
    """

    model_config = ConfigDict(extra="forbid")

    replication: int = Field(ge=0)
    seed: int = Field(ge=0)
    matched_passengers: int = Field(ge=0)
    mean_difference_s: float | None
    passenger_split: PassengerSplit


class ReplicationStatistics(BaseModel):
    """Section 10 point estimate and confidence interval for `D_bar`."""

    model_config = ConfigDict(extra="forbid")

    replications: int = Field(ge=1)
    mean_difference_s: float | None
    sample_std_s: float | None
    standard_error_s: float | None
    confidence_level: float = Field(gt=0, lt=1)
    confidence_interval_s: tuple[float, float] | None


class ReplicationComparisonResponse(BaseModel):
    """R paired replications of one connection, strategy and seed."""

    model_config = ConfigDict(extra="forbid")

    connection_id: str
    holding_strategy: str = Field(min_length=1)
    base_seed: int = Field(ge=0)
    summaries: list[ReplicationSummary]
    statistics: ReplicationStatistics


def _t_critical(degrees_of_freedom: int, confidence_level: float) -> float:
    """Two-sided critical value from the t distribution, no scipy dependency.

    Uses the Cornish-Fisher expansion of the normal quantile onto the t
    distribution (Fisher-Cornish, 1960), accurate to within about 0.1% for
    df >= 2 at the confidence levels this project uses (90-99%). Falls back
    to the normal quantile for df <= 0, an uninformative pilot run rather
    than a crash.
    """
    alpha = 1 - confidence_level
    z = _STANDARD_NORMAL.inv_cdf(1 - alpha / 2)
    if degrees_of_freedom <= 0:
        return z
    g1 = (z**3 + z) / 4
    g2 = (5 * z**5 + 16 * z**3 + 3 * z) / 96
    g3 = (3 * z**7 + 19 * z**5 + 17 * z**3 - 15 * z) / 384
    g4 = (79 * z**9 + 776 * z**7 + 1482 * z**5 - 1920 * z**3 - 945 * z) / 92160
    df = degrees_of_freedom
    return z + g1 / df + g2 / df**2 + g3 / df**3 + g4 / df**4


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

    Returns `ceil(((z_{1-alpha/2} + z_{1-power}) * sigma_d / delta) ** 2)`,
    rounded up so the plan always meets or exceeds the target power.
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
    z_alpha = _STANDARD_NORMAL.inv_cdf(1 - alpha / 2)
    z_power = _STANDARD_NORMAL.inv_cdf(power)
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


def _replication_summary(
    service: SimulationRunService,
    request: SimulationRunRequest,
    replication: int,
    seed: int,
) -> ReplicationSummary:
    """Run the holding and no-holding pair for one replication and summarize it.

    Both run through `SimulationRunService`, so each keeps only its cached
    JSON response (capped at `MAX_CACHED_RUNS`); no event log survives past
    the run's own temporary directory.
    """
    seeded_request = _base_request(request, master_seed=seed)
    holding_request, baseline_request = paired_requests(seeded_request)
    holding = service.run(holding_request)
    no_holding = service.run(baseline_request)
    matched = match_passengers(
        holding.passenger_outcomes, no_holding.passenger_outcomes
    )
    duration_s = max(holding.duration_s, no_holding.duration_s)
    differences = [
        difference
        for passenger in matched
        if (difference := outcome_difference(passenger, duration_s)) is not None
    ]
    return ReplicationSummary(
        replication=replication,
        seed=seed,
        matched_passengers=len(differences),
        mean_difference_s=fmean(differences) if differences else None,
        passenger_split=split_passengers(matched, duration_s),
    )


def _aggregate(
    summaries: list[ReplicationSummary], confidence_level: float
) -> ReplicationStatistics:
    """Section 10: mean, sample standard deviation and CI of `D_bar`."""
    values = [s.mean_difference_s for s in summaries if s.mean_difference_s is not None]
    replications = len(summaries)
    if len(values) < 2:
        return ReplicationStatistics(
            replications=replications,
            mean_difference_s=values[0] if values else None,
            sample_std_s=None,
            standard_error_s=None,
            confidence_level=confidence_level,
            confidence_interval_s=None,
        )
    mean = fmean(values)
    # pstdev divides by n; the sample standard deviation (section 10) divides
    # by n - 1, so it is derived from pstdev's population variance.
    sample_variance = pstdev(values) ** 2 * len(values) / (len(values) - 1)
    sample_std = math.sqrt(sample_variance)
    standard_error = sample_std / math.sqrt(len(values))
    t_crit = _t_critical(len(values) - 1, confidence_level)
    half_width = t_crit * standard_error
    return ReplicationStatistics(
        replications=replications,
        mean_difference_s=mean,
        sample_std_s=sample_std,
        standard_error_s=standard_error,
        confidence_level=confidence_level,
        confidence_interval_s=(mean - half_width, mean + half_width),
    )


def run_replications(
    service: SimulationRunService,
    request: SimulationRunRequest,
    replications: int,
    *,
    confidence_level: float = 0.95,
) -> ReplicationComparisonResponse:
    """Run `replications` paired replications and return their summaries.

    Replication r's holding and no-holding run share a seed spawned from
    `SeedSequence(request.master_seed)` (section 9), so they share the same
    random scenario; different replications use different seeds. Only each
    replication's summary is kept (section 10), never its event log.

    Raises `UnknownConnectionError` for an unknown connection; simulator and
    file errors propagate, as for a single run.
    """
    # A request with no master_seed override runs from the committed
    # scenario's own seed, so a plain replication run without one still
    # reproduces what /simulation/comparison would do at replication 0.
    base_seed = request.master_seed
    if base_seed is None:
        base_seed = service.starting_conditions(request.connection_id).master_seed
    seeds = spawn_seeds(base_seed, replications)
    summaries = [
        _replication_summary(service, request, replication, seed)
        for replication, seed in enumerate(seeds)
    ]
    holding_request, _ = paired_requests(_base_request(request))
    return ReplicationComparisonResponse(
        connection_id=request.connection_id,
        holding_strategy=holding_request.strategy,
        base_seed=base_seed,
        summaries=summaries,
        statistics=_aggregate(summaries, confidence_level),
    )
