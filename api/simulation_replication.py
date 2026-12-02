# AI contribution: 50% or more AI-generated
"""Run R paired replications of a scenario's holding vs. no-holding strategies.

Implements US-6.2 (#438) from Mathematical Foundations sections 9 and 10.
Replication r of both runs shares its random scenario: one
`numpy.random.SeedSequence` is spawned into R child sequences and child r's
seed becomes `master_seed` for both the holding and no-holding run of
replication r (common random numbers, section 9).

Only a per-replication summary is kept: the paired difference `D_r`
(section 9) over matched passengers, and the passenger split used to compute
it. Replication runs skip the shared run cache, so a replication request
never evicts a run someone has open, and no event log is kept past each
run's own temporary directory.
"""

from __future__ import annotations

import math
from collections.abc import Sequence
from statistics import fmean, stdev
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

# The Security wiki's "simulation hours x replications cap", so one request
# cannot start unbounded runs. It also sizes the t table below.
MAX_REPLICATIONS: Final = 50

# Section 10's interval is reported at 95%, the level the route always uses.
CONFIDENCE_LEVEL: Final = 0.95

# Exact two-sided t(0.975, df) for df = 1 to MAX_REPLICATIONS - 1, from the
# t distribution's closed form for whole-number df, checked against a t table.
# Series approximations are 4% to 17% low at df = 2 (too narrow an interval),
# and SciPy is not a project dependency.
_T_CRITICAL_95: Final = (
    12.7062, 4.3027, 3.1824, 2.7764, 2.5706, 2.4469, 2.3646, 2.3060, 2.2622,
    2.2281, 2.2010, 2.1788, 2.1604, 2.1448, 2.1314, 2.1199, 2.1098, 2.1009,
    2.0930, 2.0860, 2.0796, 2.0739, 2.0687, 2.0639, 2.0595, 2.0555, 2.0518,
    2.0484, 2.0452, 2.0423, 2.0395, 2.0369, 2.0345, 2.0322, 2.0301, 2.0281,
    2.0262, 2.0244, 2.0227, 2.0211, 2.0195, 2.0181, 2.0167, 2.0154, 2.0141,
    2.0129, 2.0117, 2.0106, 2.0096,
)  # fmt: skip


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

    Both runs skip the shared cache: it holds only `MAX_CACHED_RUNS` full
    responses, so caching 2R replication runs would evict the runs users
    have open. Only the returned summary outlives this call.
    """
    seeded_request = _base_request(request, master_seed=seed)
    holding_request, baseline_request = paired_requests(seeded_request)
    holding = service.run_without_cache(holding_request)
    no_holding = service.run_without_cache(baseline_request)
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


def replication_statistics(
    mean_differences: Sequence[float | None],
) -> ReplicationStatistics:
    """Section 10: mean, sample standard deviation and 95% CI of `D_bar`.

    Takes each replication's `D_r`; a replication with no matched passenger
    (`None`) still counts toward `replications` but not toward the estimate.
    """
    values = [value for value in mean_differences if value is not None]
    replications = len(mean_differences)
    if len(values) < 2:
        return ReplicationStatistics(
            replications=replications,
            mean_difference_s=values[0] if values else None,
            sample_std_s=None,
            standard_error_s=None,
            confidence_level=CONFIDENCE_LEVEL,
            confidence_interval_s=None,
        )
    mean = fmean(values)
    sample_std = stdev(values)  # divides by n - 1, as section 10 requires
    standard_error = sample_std / math.sqrt(len(values))
    half_width = _T_CRITICAL_95[len(values) - 2] * standard_error
    return ReplicationStatistics(
        replications=replications,
        mean_difference_s=mean,
        sample_std_s=sample_std,
        standard_error_s=standard_error,
        confidence_level=CONFIDENCE_LEVEL,
        confidence_interval_s=(mean - half_width, mean + half_width),
    )


def run_replications(
    service: SimulationRunService,
    request: SimulationRunRequest,
    replications: int,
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
        statistics=replication_statistics(
            [summary.mean_difference_s for summary in summaries]
        ),
    )
