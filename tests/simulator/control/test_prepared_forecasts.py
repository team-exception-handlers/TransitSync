# AI contribution: 50% or more AI-generated
"""Prepared forecast reuse agrees exactly with the standalone public evaluator.

Reuse must stay inside one immutable observation. These properties exercise
different holds and horizon clipping against the original downstream arithmetic.
Non-integer cost weights expose changes in summation order that integer-only
examples could miss. Repeated candidates check cache isolation explicitly.
"""

from dataclasses import replace

import pytest
from hypothesis import given, settings
from hypothesis import strategies as st

from simulator.control.break_even import BreakEvenWeights
from simulator.control.downstream import (
    evaluate_downstream,
    prepare_downstream,
    prepare_projection,
    project_visits,
)
from simulator.control.interface import PlatformState
from tests.simulator.control.downstream_helpers import harmful_snapshot
from tests.simulator.control.rolling_helpers import snapshot
from tests.simulator.control.test_rolling_horizon import planner


@given(st.integers(0, 300), st.integers(0, 300), st.integers(300, 1200))
@settings(max_examples=30)
def test_prepared_candidates_match_standalone_costs(first, second, end_s):
    """Graph/marginal-cost caches must not retain a preceding candidate's hold."""
    observation = harmful_snapshot()
    project = prepare_projection(observation, end_s)
    baseline = project({})
    weights = BreakEvenWeights(w_wait=1.3, w_onboard=0.7)
    score = prepare_downstream(baseline, observation, weights, end_s)
    ordered_score = prepare_downstream(
        baseline, observation, weights, end_s, ordered=True
    )
    for hold in (first, second, first):
        holds = {("A", 0, 0): hold}
        candidate = project(holds)
        assert candidate == project_visits(observation, holds, end_s)
        assert score(candidate) == evaluate_downstream(
            baseline, candidate, observation, weights, end_s
        )
        assert ordered_score(candidate) == score(candidate)
        assert score(candidate[::-1]) == score(candidate)
        assert score(candidate[:-1]) == evaluate_downstream(
            baseline, candidate[:-1], observation, weights, end_s
        )


def _queued_snapshot():
    """Harmful forecast with queues, and A's first visit still to arrive."""
    seen = harmful_snapshot()
    return replace(
        seen,
        platforms=(PlatformState("P1", 7, None), PlatformState("P2", 11, None)),
        future_visits=(replace(seen.future_visits[0], arrived=False),)
        + seen.future_visits[1:],
    )


def _train_a_full(seen):
    """Fill train A so it cannot serve any queue."""
    return replace(
        seen,
        trains=tuple(
            replace(t, onboard_load=t.capacity) if t.train_id == "A" else t
            for t in seen.trains
        ),
    )


def _first_visit_arrived(seen):
    """Mark A's first visit as already at its platform."""
    first = replace(seen.future_visits[0], arrived=True)
    return replace(seen, future_visits=(first,) + seen.future_visits[1:])


@pytest.mark.parametrize("variant", [_train_a_full, _first_visit_arrived])
def test_prepared_waiting_cost_matches_full_and_arrived_services(variant):
    """Full and already arrived trains must not be charged for platform queues."""
    weights = BreakEvenWeights(w_wait=1.3, w_onboard=0.7)
    end_s = 900
    changed = []
    for observation in (_queued_snapshot(), variant(_queued_snapshot())):
        project = prepare_projection(observation, end_s)
        baseline = project({})
        score = prepare_downstream(baseline, observation, weights, end_s)
        ordered = prepare_downstream(
            baseline, observation, weights, end_s, ordered=True
        )
        costs = []
        for hold in (0, 45, 120):
            candidate = project({("A", 0, 0): hold})
            expected = evaluate_downstream(
                baseline, candidate, observation, weights, end_s
            )
            assert score(candidate) == expected
            assert ordered(candidate) == expected
            costs.append(expected)
        changed.append(costs)
    assert changed[0] != changed[1]


def test_reused_planner_starts_fresh_after_the_observation_changes():
    """A new load may change the optimum; caches cannot outlive the decision."""
    policy = planner()
    useful = policy.plan(snapshot(load=10))
    expensive = policy.plan(snapshot(load=200))
    assert useful.hold_s == 10
    assert expensive.hold_s == 0
    assert expensive == planner().plan(snapshot(load=200))


def test_full_caches_still_give_exact_results(monkeypatch):
    """Past the entry limit results are recomputed, never wrong or stale."""
    import simulator.control.downstream as downstream

    monkeypatch.setattr(downstream, "MEMO_LIMIT", 1)
    observation = harmful_snapshot()
    end_s = 900
    project = prepare_projection(observation, end_s)
    baseline = project({})
    weights = BreakEvenWeights(w_wait=1.3, w_onboard=0.7)
    score = prepare_downstream(baseline, observation, weights, end_s, ordered=True)
    for hold in (0, 45, 120, 45, 0):
        holds = {("A", 0, 0): hold}
        candidate = project(holds)
        assert candidate == project_visits(observation, holds, end_s)
        assert score(candidate) == evaluate_downstream(
            baseline, candidate, observation, weights, end_s
        )
