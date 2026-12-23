# AI contribution: 50% or more AI-generated
"""Full-stop clearance buffer between trains at one platform (#366).

After a train leaves, the next may not enter for ``clearance_buffer_s``. A
held leader leaves later, so its follower waits longer; holds never break the
buffer. Times are seconds. The leader is due out at 30 s and the follower
arrives at 70 s; the minimum gap is 60 s.
"""

from dataclasses import dataclass
from typing import ClassVar

import pytest
from hypothesis import given, settings
from hypothesis import strategies as st

from simulator.control.decision import DecisionPipeline
from simulator.control.interface import (
    DecisionController,
    HoldAction,
    ObservationSnapshot,
    as_actions,
)
from simulator.control.validation import find_rule_violations
from simulator.engine.event_queue import Scheduler
from simulator.engine.events import Event, TrainArrival, TrainDeparture
from simulator.trains.train import ScheduledStop, Train
from simulator.trains.train_component import TrainComponent


@dataclass(frozen=True)
class HoldLeader(DecisionController):
    """Test-only Strategy: hold the leader for a known time."""

    hold_s: float
    name: ClassVar[str] = "hold_leader"

    def evaluate(self, observation: ObservationSnapshot) -> tuple[HoldAction, ...]:
        held = self.hold_s > 0 and observation.train_id == "lead"
        return as_actions(HoldAction("lead", self.hold_s, self.name) if held else None)


def run(hold_s, buffer_s, follower_s=70):
    """Return the event records and each train's arrival and departure times."""
    trains = [
        Train("lead", 100, (ScheduledStop("S", "P", 0, 30),), line_id="green"),
        Train(
            "follow",
            100,
            (ScheduledStop("S", "P", follower_s, follower_s + 30),),
            line_id="green",
        ),
    ]
    component = TrainComponent(
        trains,
        60,
        clearance_buffer_s=buffer_s,
        decision=DecisionPipeline(HoldLeader(hold_s)),
    )
    scheduler = Scheduler()
    component.start(scheduler)
    events: list[Event] = []

    def process(event: Event) -> None:
        events.append(event)
        component.handle(event, scheduler)

    scheduler.run_until(2000, process)
    times = {
        (type(e).__name__, e.train_id): e.time_s
        for e in events
        if isinstance(e, TrainArrival | TrainDeparture)
    }
    return [e.to_record() for e in events], times


@pytest.mark.parametrize(
    ("hold_s", "buffer_s", "lead_leaves", "follow_arrives"),
    [
        # Leader leaves at 30; 30 + 30 = 60 is before the follower's 70 s
        (0, 30, 30, 70),
        # Held to 90, so the follower waits for 90 + 30 = 120 s
        (60, 30, 90, 120),
        # With no buffer it enters just after the held leader leaves
        (60, 0, 90, 90),
    ],
)
def test_follower_waits_for_the_buffer_behind_a_held_leader(
    hold_s, buffer_s, lead_leaves, follow_arrives
):
    records, times = run(hold_s, buffer_s)
    assert times[("TrainDeparture", "lead")] == lead_leaves
    assert times[("TrainArrival", "follow")] == pytest.approx(follow_arrives)
    assert find_rule_violations(records, 90, 60, buffer_s) == []


@pytest.mark.parametrize("buffer_s", [-1, float("nan"), True])
def test_component_rejects_a_bad_buffer(buffer_s):
    with pytest.raises(ValueError, match="Clearance buffer"):
        TrainComponent([], 60, clearance_buffer_s=buffer_s)


@settings(max_examples=60, derandomize=True)
@given(
    hold_s=st.integers(0, 90),
    buffer_s=st.integers(0, 60),
    follower_s=st.integers(31, 400),
)
def test_holds_never_break_the_clearance_buffer(hold_s, buffer_s, follower_s):
    records, times = run(hold_s, buffer_s, follower_s)
    gap = times[("TrainArrival", "follow")] - times[("TrainDeparture", "lead")]
    assert gap >= buffer_s
    assert find_rule_violations(records, 90, 60, buffer_s) == []
