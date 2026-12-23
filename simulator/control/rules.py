# AI contribution: 50% or more AI-generated
"""Rule checking and enforcement layer for transit control actions
(US-2.4, US-2.5, Task 2.4.1, Task 2.5.4, Task 2.4.4, Task 2.5.8, #50, #57, #53,
#58, #435).
"""

from __future__ import annotations

from collections.abc import Callable

from simulator.control.decision import HoldDecision
from simulator.control.hold_search import project_departure_s
from simulator.control.interface import HoldAction, ObservationSnapshot
from simulator.control.settings import OperatingRulesConfig

# Floating-point slack for "extra delay equals the limit", as in the search
_TOLERANCE_S = 1e-9


class RuleViolationError(ValueError):
    """Raised when an action violates an unclampable operating rule."""


def _only_cascaded_transfers(observation: ObservationSnapshot) -> bool:
    """One-hop rule (Task 2.4.4, #53, #399): every group walking to this
    train's platform came off a feeder that was itself late from a hold.

    Holding then only passes a hold on to another train. If any group came
    off an on-time feeder, the hold also protects them, so it is allowed.
    """
    groups = [
        group
        for group in observation.incoming_transfers
        if group.platform_id == observation.platform_id
    ]
    return bool(groups) and all(group.feeder_system_delayed for group in groups)


class OperatingRulesEnforcer:
    """Enforces scenario operating rules and connection

    protection on control actions (US-2.4, US-2.5, #53, #57, #58).
    """

    def __init__(self, rules: OperatingRulesConfig) -> None:
        self.rules = rules

    def validate(
        self,
        action: HoldAction,
        observation: ObservationSnapshot | None = None,
    ) -> HoldDecision:
        """Validate a proposed HoldAction against operating rules,

        one-hop constraints, and apply clamping/refusal strategies.
        ``max_hold_time`` limits the hold's extra delay, departure with the
        hold minus departure without it, both projected from ``observation``
        at decision time (#435, Mathematical Foundations sections 1 and 8).
        A disruption that starts later can still push the real delay past it.
        """
        duration = action.duration_s
        if observation is not None and _only_cascaded_transfers(observation):
            return HoldDecision(
                duration,
                0.0,
                "refused: one-hop constraint violation (feeder already system-delayed)",
            )
        extra_delay = _extra_delay(observation)
        limit = self.rules.max_hold_time
        delay_s = extra_delay(duration)
        if delay_s <= limit + _TOLERANCE_S:
            return HoldDecision(duration, duration, action.reason, delay_s)

        action_type = self.rules.rule_action_map.get("max_hold_exceeded", "CLAMP")
        refused = HoldDecision(
            duration,
            0.0,
            f"refused: extra delay {delay_s:g} s over max hold {limit:g} s "
            f"({action.reason})",
        )
        if action_type == "REFUSE":
            return refused
        if action_type != "CLAMP":
            raise RuleViolationError(
                f"Unknown action type {action_type!r} for max_hold_exceeded"
            )
        # Shorten by the overshoot, then project again: a suspension or gap
        # can make the shorter hold still too long, which is then refused
        clamped = duration - (delay_s - limit)
        if clamped <= 0:
            return refused
        clamped_delay_s = extra_delay(clamped)
        if clamped_delay_s > limit + _TOLERANCE_S:
            return refused
        return HoldDecision(
            duration,
            clamped,
            f"{action.reason} (clamped to max_hold_time {limit:g} s)",
            clamped_delay_s,
        )


def _extra_delay(observation: ObservationSnapshot | None) -> Callable[[float], float]:
    """Return hold seconds -> extra delay seconds for this decision.

    Without the current stop (older callers and tests) the hold itself is the
    extra delay, which was the rule before #435.
    """
    if observation is None or observation.current_visit is None:
        return lambda hold_s: hold_s
    ready_s = observation.time_s
    no_hold_s = project_departure_s(observation, ready_s)
    return lambda hold_s: project_departure_s(observation, ready_s + hold_s) - no_hold_s
