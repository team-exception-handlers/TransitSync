# AI contribution: 50% or more AI-generated
"""Tests for operating rules enforcement, clamping, refusal, and logging
(US-2.4, US-2.5, Task 2.4.1, Task 2.5.4, Task 2.5.8, #50, #57, #58, #399, #435).
"""

import pytest
from hypothesis import given, settings
from hypothesis import strategies as st

from simulator.control.hold_search import project_departure_s
from simulator.control.interface import (
    CurrentVisitState,
    HoldAction,
    IncomingTransfer,
    ObservationSnapshot,
    PlatformState,
)
from simulator.control.rules import OperatingRulesEnforcer, RuleViolationError
from simulator.control.settings import OperatingRulesConfig
from simulator.trains.suspension import LineSuspension
from tests.simulator.control.test_clearance_spike import run_departure


def test_action_within_limits_passes_unmodified():
    rules = OperatingRulesConfig(max_hold_time=300.0)
    enforcer = OperatingRulesEnforcer(rules)
    action = HoldAction(train_id="train_1", duration_s=120.0, reason="test")

    decision = enforcer.validate(action)
    assert decision.requested_s == 120.0
    assert decision.applied_s == 120.0
    assert decision.reason == "test"


def test_max_hold_exceeded_clamps_when_configured():
    rules = OperatingRulesConfig(
        max_hold_time=100.0, rule_action_map={"max_hold_exceeded": "CLAMP"}
    )
    enforcer = OperatingRulesEnforcer(rules)
    action = HoldAction(train_id="train_1", duration_s=120.0, reason="test")

    decision = enforcer.validate(action)
    assert decision.requested_s == 120.0
    assert decision.applied_s == 100.0
    assert "clamped to max_hold_time" in decision.reason


def test_max_hold_exceeded_refuses_when_configured():
    rules = OperatingRulesConfig(
        max_hold_time=100.0, rule_action_map={"max_hold_exceeded": "REFUSE"}
    )
    enforcer = OperatingRulesEnforcer(rules)
    action = HoldAction(train_id="train_1", duration_s=120.0, reason="test")

    decision = enforcer.validate(action)
    assert decision.requested_s == 120.0
    assert decision.applied_s == 0.0
    assert decision.reason == "refused: extra delay 120 s over max hold 100 s (test)"


def test_unknown_rule_action_raises_error():
    rules = OperatingRulesConfig(
        max_hold_time=100.0, rule_action_map={"max_hold_exceeded": "INVALID"}
    )
    enforcer = OperatingRulesEnforcer(rules)
    action = HoldAction(train_id="train_1", duration_s=120.0, reason="test")

    with pytest.raises(RuleViolationError, match="Unknown action type"):
        enforcer.validate(action)


def one_hop_snapshot(*delayed_flags, platform="green"):
    """Snapshot of green-1 deciding at green with one group per flag (#399)."""
    groups = tuple(
        IncomingTransfer(f"g{i}", platform, 10, 120.0, 200.0, 90.0, 10, flag)
        for i, flag in enumerate(delayed_flags)
    )
    return ObservationSnapshot(
        100.0, "green-1", "mcgill", "green", 100.0, (), (), groups
    )


@pytest.mark.parametrize(
    ("flags", "platform", "applied_s"),
    [
        ((True,), "green", 0.0),
        ((True, True), "green", 0.0),
        ((True, False), "green", 120.0),
        ((False,), "green", 120.0),
        ((True,), "orange", 120.0),
        ((), "green", 120.0),
    ],
    ids=["delayed", "all-delayed", "mixed", "on-time", "other-platform", "none"],
)
def test_one_hop_refuses_only_when_every_group_came_off_a_held_feeder(
    flags, platform, applied_s
):
    enforcer = OperatingRulesEnforcer(OperatingRulesConfig(max_hold_time=300.0))
    action = HoldAction(train_id="green-1", duration_s=120.0, reason="test")

    decision = enforcer.validate(action, one_hop_snapshot(*flags, platform=platform))

    assert decision.requested_s == 120.0
    assert decision.applied_s == applied_s
    assert ("one-hop" in decision.reason) is (applied_s == 0.0)


def ready_snapshot(ready_s, previous_s=None, suspensions=()):
    """green-1 ready at its trip origin; gap 90 s after ``previous_s`` (#435)."""
    return ObservationSnapshot(
        ready_s,
        "green-1",
        "mcgill",
        "green",
        ready_s,
        (),
        (PlatformState("green", 0, previous_s),),
        (),
        suspensions=suspensions,
        current_visit=CurrentVisitState("green", True),
    )


def validate(limit_s, request_s, observation, action="CLAMP"):
    rules = OperatingRulesConfig(
        max_hold_time=limit_s, rule_action_map={"max_hold_exceeded": action}
    )
    hold = HoldAction("green-1", request_s, "test")
    return OperatingRulesEnforcer(rules).validate(hold, observation)


CLOSED_300_TO_450 = (LineSuspension("green", 300, 450),)


@pytest.mark.parametrize("request_s", [20, 200])
def test_hold_pushed_into_a_suspension_is_refused(request_s):
    """Ready 280, no-hold departure 280. 20 s lands in [300, 450) and leaves at
    450: 170 s extra, over 120, and 20 - 50 is no hold. 200 s leaves at 480
    (200 extra); clamped to 120 it lands at 400, still 170 s extra."""
    decision = validate(120, request_s, ready_snapshot(280, None, CLOSED_300_TO_450))
    assert (decision.applied_s, decision.extra_delay_s) == (0, 0)
    extra = 170 if request_s == 20 else 200
    assert (
        decision.reason == f"refused: extra delay {extra} s over max hold 120 s (test)"
    )


@pytest.mark.parametrize("action", ["CLAMP", "REFUSE"])
def test_hold_that_only_waits_out_the_gap_is_allowed(action):
    """Ready 100, gap clears 50 + 90 = 140; 80 s leaves at 180, 40 s extra."""
    decision = validate(40, 80, ready_snapshot(100, 50), action)
    assert (decision.applied_s, decision.extra_delay_s) == (80, 40)
    assert decision.reason == "test"


def test_clamped_hold_lands_exactly_on_the_limit():
    """100 s would leave at 200, 60 s extra; minus the 20 s overshoot, 80 s
    leaves at 180, exactly 40 s after the no-hold departure."""
    decision = validate(40, 100, ready_snapshot(100, 50))
    assert (decision.applied_s, decision.extra_delay_s) == (80, 40)
    assert decision.reason == "test (clamped to max_hold_time 40 s)"


def test_allowed_hold_leaves_at_its_projected_departure():
    """End to end: the 80 s hold under a 40 s limit leaves the train at 180 s."""
    rules = OperatingRulesEnforcer(OperatingRulesConfig(max_hold_time=40))
    departure_s, _ = run_departure(
        80, 999, (), ready_s=100, previous_s=50, enforcer=rules
    )
    assert departure_s == 180


@settings(max_examples=200, derandomize=True)
@given(
    ready=st.integers(0, 600),
    previous=st.one_of(st.none(), st.integers(0, 600)),
    closure=st.one_of(st.none(), st.tuples(st.integers(0, 900), st.integers(1, 300))),
    request=st.integers(1, 600),
    limit=st.integers(5, 300),
    action=st.sampled_from(["CLAMP", "REFUSE"]),
)
def test_extra_delay_never_exceeds_the_maximum_hold(
    ready, previous, closure, request, limit, action
):
    suspensions = (
        ()
        if closure is None
        else (LineSuspension("green", closure[0], closure[0] + closure[1]),)
    )
    observation = ready_snapshot(ready, previous, suspensions)
    decision = validate(limit, request, observation, action)
    no_hold_s = project_departure_s(observation, ready)
    actual = project_departure_s(observation, ready + decision.applied_s) - no_hold_s
    assert decision.applied_s <= request
    assert decision.extra_delay_s == pytest.approx(actual)
    assert decision.extra_delay_s <= limit + 1e-9
