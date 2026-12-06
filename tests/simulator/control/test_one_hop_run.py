# AI contribution: 50% or more AI-generated
"""One-hop rule inside a full run (#53, #399).

``rem-1`` stops at ``up`` (leaves at 30 s) and reaches McGill 70 s later.
``green-1`` is ready to leave McGill at 200 s. Walks take at least 30 s.

- Feeder held: the strategy holds ``rem-1`` 60 s at ``up``, so it reaches
  McGill at 30 + 60 + 70 = 160 s, late from a hold. Its group is still
  walking at 200 s (160 + 30 = 190 s at the earliest, mean 120 s), so the
  green hold would only pass the REM hold on, and the rules refuse it
- Feeder on time: no REM hold, so the same green request is applied
"""

import json
from types import SimpleNamespace

import pytest

from simulator.control.decision import DecisionPipeline
from simulator.control.interface import DecisionController, HoldAction
from simulator.control.observation_builder import ObservationBuilder
from simulator.control.rules import OperatingRulesEnforcer
from simulator.control.settings import OperatingRulesConfig
from simulator.engine.random_streams import StreamManager
from simulator.engine.runner import run_scenario
from simulator.passengers import (
    CorridorQueue,
    DemandPeriod,
    DemandProfile,
    TransferComponent,
    TransferRoute,
)
from simulator.passengers.platform_queue import PlatformQueue
from simulator.trains.train import ScheduledStop, Train
from simulator.trains.train_component import TrainComponent


class HoldAtPlatforms(DecisionController):
    """Ask for a 60 s hold at each listed platform, never elsewhere."""

    name = "hold_at_platforms"

    def __init__(self, platforms):
        self.platforms = platforms

    def evaluate(self, observation):
        if observation.platform_id not in self.platforms:
            return ()
        return (HoldAction(observation.train_id, 60.0, "test hold"),)


def build_components(streams, held_platforms):
    """McGill with one REM feeder group walking to green."""
    route = TransferRoute(
        station_id="mcgill",
        feeder_platform_id="rem",
        connecting_platform_id="green",
        demand_profile=DemandProfile((DemandPeriod(0, 1000, 60),)),
        transfer_fractions={"bonaventure": 1},
        corridor=CorridorQueue(6000),
        walking_mean_s=120.0,
        walking_min_s=30.0,
    )
    transfers = TransferComponent(
        [route],
        streams,
        feeder_delayed=lambda train_id: trains.system_delayed(train_id),
    )
    rem = (
        ScheduledStop("up", "rem_up", 0, 30),
        ScheduledStop("mcgill", "rem", 100, 130),
    )
    trains = TrainComponent(
        [
            Train("rem-1", 800, rem, line_id="rem"),
            Train("green-1", 800, (ScheduledStop("mcgill", "green", 150, 200),)),
        ],
        passenger_queue=PlatformQueue(("green",), passengers=transfers.passengers),
        decision=DecisionPipeline(
            HoldAtPlatforms(held_platforms),
            builder=ObservationBuilder([transfers]),
            enforcer=OperatingRulesEnforcer(OperatingRulesConfig(max_hold_time=300.0)),
        ),
    )
    return [transfers, trains]


@pytest.mark.parametrize(
    ("held_platforms", "green_applied_s"),
    [({"rem_up", "green"}, 0.0), ({"green"}, 60.0)],
    ids=["feeder-held", "feeder-on-time"],
)
def test_green_hold_is_refused_only_for_a_held_feeders_transfers(
    tmp_path, held_platforms, green_applied_s
):
    result = run_scenario(
        SimpleNamespace(master_seed=42, duration_s=1000.0),
        StreamManager,
        lambda _scenario, streams: build_components(streams, held_platforms),
        tmp_path,
    )

    events = [json.loads(line) for line in result.events_path.read_text().splitlines()]
    holds = {e["train_id"]: e for e in events if e["event_type"] == "hold"}
    assert holds["green-1"]["requested_s"] == 60.0
    assert holds["green-1"]["applied_s"] == green_applied_s
    assert ("one-hop" in holds["green-1"]["reason"]) is (green_applied_s == 0.0)
    if "rem_up" in held_platforms:
        assert holds["rem-1"]["applied_s"] == 60.0
