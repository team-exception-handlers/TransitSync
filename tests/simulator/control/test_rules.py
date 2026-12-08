# AI contribution: 50% or more AI-generated
"""Tests for operating rules enforcement, clamping, refusal, and logging
(US-2.4, US-2.5, Task 2.4.1, Task 2.5.4, #50, #57, #58, #399).
"""

import pytest

from simulator.control.interface import (
    HoldAction,
    IncomingTransfer,
    ObservationSnapshot,
)
from simulator.control.rules import OperatingRulesEnforcer, RuleViolationError
from simulator.control.settings import OperatingRulesConfig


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
    assert "refused: over max hold" in decision.reason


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
