# AI contribution: 50% or more AI-generated
"""US-12.1 summary of a paired run, on hand-calculated examples (#478, #479)."""

import pytest

from api.passenger_metrics import compute_passenger_metrics
from api.passenger_outcomes import MatchedPassenger, PassengerOutcome
from api.simulation_summary import summarize_holds, summarize_pair
from api.station_view import (
    DecisionResponse,
    EstimatedTrainResponse,
    EstimatesResponse,
    SeenTrueResponse,
    SimulationRunResponse,
)

RUN_END_S = 3600.0


def decision(time_s, train_id, applied_s, extra_delay_s=None):
    return DecisionResponse(
        time_s=time_s,
        train_id=train_id,
        station_id="mcgill",
        platform_id="green_mcgill_0",
        requested_s=applied_s,
        applied_s=applied_s,
        extra_delay_s=applied_s if extra_delay_s is None else extra_delay_s,
        reason="test",
    )


def estimate(time_s, train_id, load):
    """The held train's true onboard load at one decision."""
    train = EstimatedTrainResponse(
        train_id=train_id,
        predicted_arrival_s=SeenTrueResponse(seen=None, true=None),
        onboard_load=SeenTrueResponse(seen=load, true=load),
    )
    return EstimatesResponse(
        time_s=time_s,
        train_id=train_id,
        station_id="mcgill",
        platform_id="green_mcgill_0",
        trains=[train],
        transfers=[],
    )


def outcome(passenger_id, *, train=None, boarding_s=None, departure_s=None):
    return PassengerOutcome(
        passenger_id=passenger_id,
        connection_id="mcgill",
        alighting_s=0,
        boarded_train_id=train,
        boarding_s=boarding_s,
        departure_s=departure_s,
        status="made" if train else "missed",
    )


def run(outcomes, decisions=(), estimates=()):
    """Only the fields the summary reads; the rest of a run is not needed."""
    return SimulationRunResponse.model_construct(
        passenger_metrics=compute_passenger_metrics(outcomes),
        decisions=list(decisions),
        estimates=list(estimates),
    )


def matched(holding, no_holding):
    return [
        MatchedPassenger(
            passenger_id=a.passenger_id, selected_strategy=a, without_holding=b
        )
        for a, b in zip(holding, no_holding, strict=True)
    ]


# A 40 s hold of g1 at t=100 s with 150 on board, and a 20 s hold of g2 at
# t=500 s with 90 on board. p1 boards g1 during its hold and would otherwise
# have left on g3 at 400 s; p2 boarded g1 before the hold (t=95), so the hold
# did not connect them; p3 misses in both runs.
HOLDING = [
    outcome("p1", train="g1", boarding_s=120, departure_s=140),
    outcome("p2", train="g1", boarding_s=95, departure_s=140),
    outcome("p3"),
]
NO_HOLDING = [
    outcome("p1", train="g3", boarding_s=390, departure_s=400),
    outcome("p2", train="g1", boarding_s=95, departure_s=100),
    outcome("p3"),
]
DECISIONS = [decision(100, "g1", 40), decision(300, "g2", 0), decision(500, "g2", 20)]
ESTIMATES = [estimate(100, "g1", 150), estimate(500, "g2", 90)]


def summary():
    holding = run(HOLDING, DECISIONS, ESTIMATES)
    return summarize_pair(
        holding, run(NO_HOLDING), matched(HOLDING, NO_HOLDING), RUN_END_S
    )


def test_counts_connections_made_in_each_run():
    result = summary()
    # p1 and p2 board a train in both runs; p3 misses in both
    assert (result.connections_made_holding, result.connections_made_no_holding) == (
        2,
        2,
    )
    assert result.connections_gained == 0


def test_time_lost_is_load_times_extra_delay_summed_over_holds():
    # No mandatory waits, so extra delay = hold: 150 x 40 + 90 x 20 = 6000 + 1800
    assert summary().time_lost_s == 7800


def test_time_lost_charges_only_the_extra_delay_of_each_hold():
    # g1's 40 s hold ends 10 s after its minimum gap would have let it go, so
    # it costs 150 x 10; g2's 20 s hold ends inside a suspension and costs 0
    decisions = [decision(100, "g1", 40, 10), decision(500, "g2", 20, 0)]
    holding = run(HOLDING, decisions, ESTIMATES[:1])
    result = summarize_pair(
        holding, run(NO_HOLDING), matched(HOLDING, NO_HOLDING), RUN_END_S
    )
    assert result.time_lost_s == 1500


def test_time_saved_counts_only_passengers_connected_by_a_hold():
    result = summary()
    # Only p1 boarded inside a hold window: 400 - 140 = 260 s saved. p2 leaves
    # 40 s later with holding but is not counted as saved or as connected.
    assert result.connected_by_hold == 1
    assert result.time_saved_s == 260


def test_typical_and_longest_hold_match_the_decision_log():
    holds = summarize_holds(DECISIONS + [decision(700, "g4", 90)])
    # Applied 40, 20 and 90 s: median 40, longest 90; the 0 s decision is no hold
    assert (holds.count, holds.typical_s, holds.longest_s) == (3, 40, 90)


def test_a_run_with_no_holds_has_no_time_lost_and_no_hold_lengths():
    result = summarize_pair(
        run(NO_HOLDING), run(NO_HOLDING), matched(NO_HOLDING, NO_HOLDING), RUN_END_S
    )
    assert result.time_lost_s == 0
    assert result.time_saved_s == 0
    assert (result.holds.count, result.holds.typical_s, result.holds.longest_s) == (
        0,
        None,
        None,
    )


def test_time_lost_is_unknown_when_a_held_train_has_no_recorded_load():
    holding = run(HOLDING, DECISIONS, ESTIMATES[:1])
    result = summarize_pair(
        holding, run(NO_HOLDING), matched(HOLDING, NO_HOLDING), RUN_END_S
    )
    assert result.time_lost_s is None


# Boarding at the hold start (100 s) runs before the hold decision, so that
# passenger was already on; boarding at the hold end (140 s) needed the hold
@pytest.mark.parametrize(("boarding_s", "expected"), [(100, 0), (100.5, 1), (140, 1)])
def test_only_boarding_after_the_hold_starts_counts_as_connected_by_it(
    boarding_s, expected
):
    holding = [outcome("p1", train="g1", boarding_s=boarding_s, departure_s=140)]
    result = summarize_pair(
        run(holding, DECISIONS, ESTIMATES),
        run(NO_HOLDING[:1]),
        matched(holding, NO_HOLDING[:1]),
        RUN_END_S,
    )
    assert result.connected_by_hold == expected
