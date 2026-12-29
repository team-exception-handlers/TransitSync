# AI contribution: 50% or more AI-generated
"""Passenger outcomes retain missed services, later boarding and unfinished walks."""

from fastapi.testclient import TestClient

from api import main
from api.main import create_app
from api.passenger_outcomes import build_passenger_outcomes
from api.simulation_run import SimulationRunService
from api.station_layout import Connection

# One transfer from the "rem" feeder platform to the "metro" platform
CONNECTION = Connection(
    id="link",
    label="Transfer",
    from_platform_id="rem",
    to_platform_id="metro",
    corridor_id="corridor",
)


def event(kind, time, platform="metro", **fields):
    """Return one event log record, on the connecting platform by default."""
    return dict(event_type=kind, time_s=time, platform_id=platform, **fields)


def test_outcomes_use_event_order_and_keep_unfinished_transfers():
    events = [
        event("alighting", 0, "rem", passenger_id="late"),
        event("train_departure", 3, "other", train_id="unrelated"),
        event("train_departure", 5, train_id="first"),
        event("passenger_arrival", 6, passenger_id="late"),
        event("alighting", 9, "rem", passenger_id="walking"),
        event("train_departure", 10, train_id="second"),
        event("alighting", 11, "rem", passenger_id="ontime"),
        event("passenger_arrival", 15, passenger_id="ontime"),
        event("boarding", 15, passenger_id="ontime", train_id="third"),
        event("boarding", 15, passenger_id="late", train_id="third"),
        event("train_departure", 15, train_id="third"),
        event("alighting", 17, "rem", passenger_id="held"),
        event("passenger_arrival", 18, passenger_id="held"),
        event("boarding", 19, passenger_id="held", train_id="fourth"),
    ]
    held, late, ontime, walking = build_passenger_outcomes(events, CONNECTION)
    assert held.status == "made"
    assert held.boarding_s == 19
    assert held.departure_s is None
    assert late.status == "missed"
    assert late.missed_train_ids == ["first", "second"]
    assert late.platform_arrival_s == 6
    assert late.boarded_train_id == "third"
    assert late.departure_s == 15
    assert late.transfer_time_s == 15
    assert late.delay_s == 10
    assert ontime.status == "made"
    assert ontime.delay_s == 0
    assert ontime.missed_train_ids == []
    assert walking.status == "pending"
    assert walking.missed_train_ids == []
    assert walking.platform_arrival_s is walking.departure_s is walking.delay_s is None


def test_outcomes_keep_missed_trains_without_a_departure_and_skip_unknown_passengers():
    events = [
        event("alighting", 0, "rem", passenger_id="stranded"),
        event("passenger_arrival", 4, passenger_id="stranded"),
        # Never alighted from the feeder, so this passenger has no outcome
        event("boarding", 4, passenger_id="ghost", train_id="first"),
        event("train_departure", 5, train_id="first"),
        event("alighting", 6, "rem", passenger_id="last"),
        event("passenger_arrival", 7, passenger_id="last"),
        event("train_departure", 8, train_id="second"),
        # The log ends before the boarded train departs
        event("boarding", 9, passenger_id="last", train_id="third"),
    ]
    outcomes = build_passenger_outcomes(events, CONNECTION)
    assert [outcome.passenger_id for outcome in outcomes] == ["last", "stranded"]
    last, stranded = outcomes
    assert last.status == "missed"
    assert last.missed_train_ids == ["second"]
    assert last.boarded_train_id == "third"
    assert last.transfer_time_s == 3
    assert last.departure_s is None
    assert last.delay_s is None
    assert stranded.status == "missed"
    assert stranded.missed_train_ids == ["first", "second"]
    assert stranded.boarded_train_id is None
    assert stranded.boarding_s is None
    assert stranded.departure_s is None
    assert stranded.delay_s is None


def test_comparison_matches_each_cached_run():
    client = TestClient(create_app())
    settings = dict(connection_id="mcgill-rem-green", strategy="connection_protection")
    response = client.post("/simulation/passenger-comparison", json=settings)
    assert response.status_code == 200
    matched = response.json()["matched_passengers"]
    for side, strategy in [
        ("without_holding", "no_control"),
        ("selected_strategy", "connection_protection"),
    ]:
        run = client.post(
            "/simulation/run", json={**settings, "strategy": strategy}
        ).json()
        outcomes = run["passenger_outcomes"]
        assert outcomes
        # By ID, since matched is in ID order and outcomes need not be. Both
        # runs come from one seed, so every passenger is on both sides (#240)
        assert {m["passenger_id"]: m[side] for m in matched} == {
            o["passenger_id"]: o for o in outcomes
        }
        metrics = run["passenger_metrics"]
        assert metrics["total_affected_passengers"] == len(outcomes)
        assert metrics["missed_connections"] == sum(
            passenger["status"] == "missed" for passenger in outcomes
        )
        assert [o["passenger_id"] for o in outcomes] == [
            t["passenger_id"] for t in run["passenger_tracks"]
        ]


def test_runs_that_are_not_a_pair_are_logged_as_a_server_error(monkeypatch, caplog):
    def not_a_pair(selected, baseline):
        raise ValueError("passenger p is on two connections")

    monkeypatch.setattr(main, "match_passengers", not_a_pair)
    client = TestClient(create_app())
    response = client.post(
        "/simulation/passenger-comparison",
        json={"connection_id": "mcgill-rem-green", "strategy": "connection_protection"},
    )

    assert response.status_code == 500
    assert response.json() == {"detail": "Passenger comparison failed"}
    assert "not a pair for connection mcgill-rem-green" in caplog.text


def test_comparison_reuses_baseline_across_slider_changes(monkeypatch):
    runs = []
    run_uncached = SimulationRunService._run_uncached

    def record_run(service, request):
        runs.append((request.strategy, request.error_magnitude, request.max_hold_time))
        return run_uncached(service, request)

    monkeypatch.setattr(SimulationRunService, "_run_uncached", record_run)
    client = TestClient(create_app())
    for error, hold in [(0, 300), (3, 60)]:
        response = client.post(
            "/simulation/passenger-comparison",
            json={
                "connection_id": "mcgill-rem-green",
                "strategy": "connection_protection",
                "error_magnitude": error,
                "max_hold_time": hold,
            },
        )
        assert response.status_code == 200
    assert sorted(runs) == [
        ("connection_protection", 0, 300),
        ("connection_protection", 3, 60),
        ("no_control", 1, None),
    ]
