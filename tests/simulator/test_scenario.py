# AI contribution: 50% or more AI-generated
"""Scenario validation against saved schedules and Toronto calendar time."""

import json
import sys
from dataclasses import replace
from datetime import date
from pathlib import Path

import pytest

from simulator.engine.runner import run_scenario
from simulator.scenario import (
    PRESET_SETTINGS,
    DatasetMetadata,
    ScenarioValidationError,
    load_scenario_file,
    load_scenario_json,
    resolve_preset,
    with_window,
)
from simulator.scenario_parameters import ScenarioParameters


@pytest.fixture
def dataset():
    return DatasetMetadata(
        dataset_id="stm-rem-test",
        coverage_start=date(2026, 8, 24),
        coverage_end=date(2026, 12, 31),
        service_day_end_s_by_interchange={
            "mcgill": 92576,  # 25:42:56
            "gare_centrale_bonaventure": 92695,  # 25:44:55
            "edouard_montpetit": 92720,  # 25:45:20
        },
        interchange_ids=frozenset(
            {"mcgill", "gare_centrale_bonaventure", "edouard_montpetit"}
        ),
    )


def load(dataset, **overrides):
    values = {
        "dataset_id": dataset.dataset_id,
        "date": "2026-10-05",
        "start_time": "07:00",
        "interchanges": ["mcgill"],
    }
    values.update(overrides)
    return load_scenario_json(json.dumps(values), {dataset.dataset_id: dataset})


@pytest.mark.parametrize(
    "interchange", ["gare_centrale_bonaventure", "mcgill", "edouard_montpetit"]
)
def test_committed_demo_scenario_matches_weekday_preset(dataset, interchange):
    """Load actual demo files; preserve one connection, seed and loader defaults.

    Compare with the preset to check every common setting, including Toronto's
    resolved start time. Policy fields stay absent so endpoint overrides do not
    compete with a policy baked into the base file.
    """
    path = (
        Path(__file__).resolve().parents[2]
        / "config"
        / "scenarios"
        / f"{interchange}.json"
    )
    network_path = path.parents[1] / "reference_network" / "network.json"
    network = json.loads(network_path.read_text(encoding="utf-8"))
    raw = json.loads(path.read_text(encoding="utf-8"))
    # Anchor the demo to both the declared weekday and actual extracted days.
    # Otherwise a re-extraction could leave these files silently pointing at
    # dates that the runtime dataset no longer contains.
    assert raw["date"] == network["reference_dates"]["weekday"]
    service_dates = tuple(
        sorted(date.fromisoformat(day["service_date"]) for day in network["schedules"])
    )
    assert date.fromisoformat(raw["date"]) in service_dates
    demo_dataset = replace(
        dataset, dataset_id="reference-network", service_dates=service_dates
    )
    scenario = load_scenario_file(path, {demo_dataset.dataset_id: demo_dataset})
    assert scenario.interchanges == (interchange,)
    assert scenario.master_seed == 42
    preset = resolve_preset(
        "weekday_morning", demo_dataset, interchanges=(interchange,)
    )
    # The preset also sets peak conditions (#264); the file keeps the
    # defaults, so only the window and seed must match
    assert scenario == replace(
        preset,
        parameters=scenario.parameters,
        operating_rules=scenario.operating_rules,
    )
    assert "control" not in raw
    assert "operating_rules" not in raw


@pytest.mark.parametrize(
    ("horizon", "start_time"),
    [(92576, "00:50"), (86401, "00:00")],
)
def test_fall_back_rejects_missing_overnight_service(dataset, horizon, start_time):
    # Nov 1 noon is EST: its GTFS origin is 01:00 EDT, not midnight.
    dataset = replace(
        dataset,
        coverage_start=date(2026, 11, 2),
        service_day_end_s_by_interchange={"mcgill": horizon},
    )
    with pytest.raises(ScenarioValidationError, match="2026-11-01"):
        load(dataset, date="2026-11-02", start_time=start_time, duration_s=60)


@pytest.mark.parametrize("horizon", [86400, 84600])
def test_fall_back_accepts_midnight_when_preceding_service_has_ended(dataset, horizon):
    # The origin is 01:00 EDT, but 24 elapsed hours end at midnight EST.
    dataset = replace(
        dataset,
        coverage_start=date(2026, 11, 2),
        service_day_end_s_by_interchange={"mcgill": horizon},
    )
    scenario = load(dataset, date="2026-11-02", start_time="00:00", duration_s=60)
    assert scenario.start_utc.isoformat() == "2026-11-02T05:00:00+00:00"


def test_spring_forward_accepts_exact_overnight_cutoff(dataset):
    # Mar 8 noon is EDT: 25:42:56 ends Mar 9 at 01:42:56 EDT.
    dataset = replace(dataset, coverage_start=date(2026, 3, 9))
    scenario = load(dataset, date="2026-03-09", start_time="01:42:56", duration_s=60)
    assert scenario.start_utc.isoformat() == "2026-03-09T05:42:56+00:00"


def test_rejects_other_timezone_instead_of_reinterpreting_coverage(dataset):
    with pytest.raises(ScenarioValidationError, match="timezone.*America/Toronto"):
        load(dataset, date="2026-08-24", start_time="03:00", timezone="UTC")


@pytest.mark.parametrize("duration", [3600, 3600.0])
def test_oversized_repetitions_return_workload_validation_error(dataset, duration):
    with pytest.raises(ScenarioValidationError, match="duration_s.*repetitions"):
        load(dataset, duration_s=duration, repetitions=10**400)


def test_defaults_and_saved_settings_round_trip(dataset):
    scenario = load(dataset)
    saved = scenario.to_dict()
    assert saved == {
        "dataset_id": "stm-rem-test",
        "date": "2026-10-05",
        "start_time": "07:00:00",
        "duration_s": 3600,
        "repetitions": 1,
        "master_seed": 42,
        "interchanges": ["mcgill"],
        "timezone": "America/Toronto",
        "dst_fold": None,
        "resolved_start_utc": "2026-10-05T11:00:00+00:00",
        "resolved_start_utc_offset": "-04:00",
        "control": {
            "strategy": "no_control",
            "hold_search": {"step_s": 5.0, "max_hold_s": 60.0},
            "weights": {"w_wait": 2.0, "w_onboard": 1.0},
            "prediction_error": {
                "arrival_kappa": 1.0,
                "transfer_kappa": 1.0,
                "load_kappa": 1.0,
            },
        },
        "operating_rules": {
            "max_hold_time": 60.0,
            "min_safe_gap": 60.0,
            "clearance_buffer_s": 30.0,
            "rule_action_map": {
                "max_hold_exceeded": "CLAMP",
                "headway_violation": "REFUSE",
                "one_hop_violation": "REFUSE",
            },
        },
        "parameters": {
            "transfer_volume": 60,
            "train_headway_s": None,
            "onboard_load": 300,
            "walking_mean_s": 120.0,
        },
    }
    assert (
        load_scenario_json(json.dumps(saved), {dataset.dataset_id: dataset}) == scenario
    )


def test_explicit_toronto_timezone_matches_default(dataset):
    assert load(dataset, timezone="America/Toronto") == load(dataset)


def test_connection_settings_round_trip_through_a_scenario_file(dataset, tmp_path):
    """Save and reload the exact connection settings, including non-default values.

    Walking parameters belong to the transfer routes, not the control JSON.
    Existing default round-trip tests protect older saved scenarios.
    """
    control = {
        "strategy": "connection_protection",
        "connection_headways_s": {"green": 300.25},
        "hold_search": {"step_s": 10, "max_hold_s": 90},
        "weights": {"w_wait": 1.5, "w_onboard": 0.75},
        "prediction_error": {
            "arrival_kappa": 0.5,
            "transfer_kappa": 2,
            "load_kappa": 0,
        },
    }
    scenario = load(dataset, control=control)
    saved = scenario.to_dict()
    assert saved["control"] == control
    path = tmp_path / "connection.json"
    path.write_text(json.dumps(saved), encoding="utf-8")
    restored = load_scenario_file(path, {dataset.dataset_id: dataset})
    assert restored.to_dict() == saved


@pytest.mark.parametrize(
    ("field", "value"),
    [
        ("duration_s", 0),
        ("duration_s", -1),
        ("duration_s", True),
        ("duration_s", "3600"),
        ("duration_s", None),
        ("duration_s", float("inf")),
        ("duration_s", float("nan")),
        ("repetitions", 0),
        ("repetitions", 1.5),
        ("repetitions", True),
        ("repetitions", None),
        ("master_seed", -1),
        ("master_seed", False),
        ("date", "2026-02-30"),
        ("date", None),
        ("start_time", "24:00"),
        ("start_time", "07:00-04:00"),
        ("start_time", None),
        ("timezone", None),
        ("timezone", "America/Vancouver"),
        ("dst_fold", True),
        ("dst_fold", 1),  # Only meaningful at an ambiguous start time.
        ("dataset_id", "missing-version"),
        ("interchanges", []),
        ("interchanges", ["mcgill", "mcgill"]),
        ("interchanges", ["unknown"]),
        ("interchanges", [42]),
        ("resolved_start_utc", "2026-10-05T12:00:00+00:00"),
        ("resolved_start_utc_offset", "-05:00"),
    ],
)
def test_invalid_values_name_the_field_instead_of_using_defaults(dataset, field, value):
    with pytest.raises(ScenarioValidationError, match=field):
        load(dataset, **{field: value})


def test_unknown_field_suggests_correction(dataset):
    with pytest.raises(
        ScenarioValidationError, match="duration.*did you mean 'duration_s'"
    ):
        load(dataset, duration=120)


@pytest.mark.parametrize("content", ["{", "[]", "null", '"scenario"'])
def test_rejects_malformed_json_or_non_object(content, dataset):
    with pytest.raises(ScenarioValidationError, match="scenario"):
        load_scenario_json(content, {dataset.dataset_id: dataset})


def test_json_integer_over_digit_limit_returns_validation_error(dataset):
    previous_limit = sys.get_int_max_str_digits()
    try:
        sys.set_int_max_str_digits(4300)
        content = '{"repetitions": ' + "9" * 4301 + "}"
        with pytest.raises(ScenarioValidationError, match="scenario JSON.*integer"):
            load_scenario_json(content, {dataset.dataset_id: dataset})
    finally:
        sys.set_int_max_str_digits(previous_limit)


def test_start_beyond_utc_date_range_returns_validation_error(dataset):
    with pytest.raises(ScenarioValidationError, match="date:.*supported date range"):
        load(dataset, date="9999-12-31", start_time="23:30")


def test_end_beyond_supported_date_range_returns_validation_error(dataset):
    dataset = replace(dataset, coverage_end=date.max)
    with pytest.raises(ScenarioValidationError, match="date:.*supported date range"):
        load(dataset, date="9999-12-31", start_time="12:00", duration_s=86400)


def test_loads_saved_scenario_file(dataset, tmp_path):
    scenario = load(dataset)
    path = tmp_path / "scenario.json"
    path.write_text(json.dumps(scenario.to_dict()), encoding="utf-8")
    assert load_scenario_file(path, {dataset.dataset_id: dataset}) == scenario


def test_missing_scenario_file_returns_clear_validation_error(dataset, tmp_path):
    with pytest.raises(ScenarioValidationError, match="could not read scenario file"):
        load_scenario_file(tmp_path / "missing.json", {dataset.dataset_id: dataset})


@pytest.mark.parametrize("content", [b"\xff", "{}".encode("utf-16")])
def test_invalid_file_encoding_returns_clear_validation_error(
    dataset, tmp_path, content
):
    path = tmp_path / "scenario.json"
    path.write_bytes(content)
    with pytest.raises(ScenarioValidationError, match="scenario file.*UTF-8") as caught:
        load_scenario_file(path, {dataset.dataset_id: dataset})
    assert str(path) in str(caught.value)


@pytest.mark.parametrize(
    ("duration", "repetitions"), [(3600, 100), (3600.0, 100), (0.1, 3_600_000)]
)
def test_accepts_workload_exactly_at_limit(dataset, duration, repetitions):
    scenario = load(dataset, duration_s=duration, repetitions=repetitions)
    assert scenario.duration_s == duration
    assert scenario.repetitions == repetitions


@pytest.mark.parametrize(("duration", "repetitions"), [(3600, 101), (360000.000001, 1)])
def test_rejects_workload_over_limit(dataset, duration, repetitions):
    with pytest.raises(ScenarioValidationError, match="100 simulated hours"):
        load(dataset, duration_s=duration, repetitions=repetitions)


def test_tiny_duration_with_large_repetitions_is_checked_without_overflow(dataset):
    # ~1 total second, although the repetition count cannot be converted to float.
    scenario = load(dataset, duration_s=1e-320, repetitions=10**320)
    assert scenario.repetitions == 10**320


@pytest.mark.parametrize("day", ["2026-08-23", "2027-01-01"])
def test_rejects_dates_outside_coverage(dataset, day):
    with pytest.raises(ScenarioValidationError, match="outside dataset coverage"):
        load(dataset, date=day)


def test_allows_crossing_midnight_within_coverage(dataset):
    scenario = load(dataset, date="2026-10-05", start_time="23:30", duration_s=3600)
    assert scenario.duration_s == 3600


def test_rejects_crossing_midnight_beyond_coverage(dataset):
    with pytest.raises(ScenarioValidationError, match="outside dataset coverage"):
        load(dataset, date="2026-12-31", start_time="23:30", duration_s=3600)


def test_before_overnight_cutoff_names_missing_service_date(dataset):
    with pytest.raises(ScenarioValidationError, match="2026-08-23"):
        load(dataset, date="2026-08-24", start_time="01:42:55", duration_s=60)


def test_accepts_exact_overnight_cutoff(dataset):
    scenario = load(dataset, date="2026-08-24", start_time="01:42:56", duration_s=60)
    assert scenario.start_time.isoformat() == "01:42:56"


def test_coverage_uses_only_selected_interchanges(dataset):
    scenario = load(dataset, date="2026-08-24", start_time="01:43", duration_s=60)
    assert scenario.interchanges == ("mcgill",)
    with pytest.raises(ScenarioValidationError, match="2026-08-23"):
        load(
            dataset,
            date="2026-08-24",
            start_time="01:43",
            duration_s=60,
            interchanges=["mcgill", "edouard_montpetit"],
        )


def test_overnight_service_from_covered_previous_date_is_available(dataset):
    scenario = load(dataset, date="2026-08-25", start_time="01:00", duration_s=60)
    assert scenario.service_date == date(2026, 8, 25)


def test_rejects_interchange_missing_from_dataset(dataset):
    dataset = replace(dataset, interchange_ids=frozenset({"edouard_montpetit"}))
    with pytest.raises(ScenarioValidationError, match="mcgill.*not in dataset"):
        load(dataset)


@pytest.mark.parametrize("horizon", [None, True, -1, float("inf")])
def test_requires_valid_horizon_for_selected_interchange(dataset, horizon):
    dataset = replace(dataset, service_day_end_s_by_interchange={"mcgill": horizon})
    with pytest.raises(
        ScenarioValidationError, match="service_day_end_s_by_interchange"
    ):
        load(dataset)


def test_spring_forward_rejects_nonexistent_start(dataset):
    dataset = replace(dataset, coverage_start=date(2026, 3, 1))
    with pytest.raises(ScenarioValidationError, match="start_time.*does not exist"):
        load(dataset, date="2026-03-08", start_time="02:30")


@pytest.mark.parametrize(
    ("fold", "utc", "offset"),
    [
        (0, "2026-11-01T05:30:00+00:00", "-04:00"),
        (1, "2026-11-01T06:30:00+00:00", "-05:00"),
    ],
)
def test_fall_back_choices_have_distinct_instants_and_round_trip(
    dataset, fold, utc, offset
):
    scenario = load(dataset, date="2026-11-01", start_time="01:30", dst_fold=fold)
    assert scenario.start_utc.isoformat() == utc
    saved = scenario.to_dict()
    assert saved["resolved_start_utc_offset"] == offset
    assert (
        load_scenario_json(json.dumps(saved), {dataset.dataset_id: dataset}) == scenario
    )


def test_fall_back_requires_explicit_fold(dataset):
    with pytest.raises(ScenarioValidationError, match="dst_fold.*occurs twice"):
        load(dataset, date="2026-11-01", start_time="01:30")


def test_fall_back_exact_overnight_cutoff_is_available(dataset):
    dataset = replace(dataset, coverage_start=date(2026, 11, 2))
    scenario = load(dataset, date="2026-11-02", start_time="01:42:56", duration_s=60)
    assert scenario.start_utc.isoformat() == "2026-11-02T06:42:56+00:00"


def test_elapsed_duration_across_fall_back_stays_within_25_hour_day(dataset):
    dataset = replace(dataset, coverage_end=date(2026, 11, 1))
    scenario = load(dataset, date="2026-11-01", start_time="00:30", duration_s=86400)
    assert scenario.duration_s == 86400


def test_with_window_moves_only_the_window(dataset):
    scenario = load(dataset, master_seed=7, parameters={"onboard_load": 300})

    moved = with_window(scenario, "05:30", 73800, dataset)

    assert (moved.start_time.isoformat(), moved.duration_s) == ("05:30:00", 73800)
    # The window, plus the UTC start worked out from it
    window = (
        "start_time",
        "duration_s",
        "resolved_start_utc",
        "resolved_start_utc_offset",
    )
    before, after = scenario.to_dict(), moved.to_dict()
    for key in window:
        del before[key], after[key]
    assert after == before


@pytest.mark.parametrize(
    ("overrides", "start_time", "duration_s", "message"),
    [
        ({}, "05:30", 0, "duration_s: must be finite"),
        ({}, "24:00", 3600, "start_time"),
        ({"date": "2026-12-31"}, "05:30", 73800, "outside dataset coverage"),
        ({"repetitions": 5}, "05:30", 73800, "100 simulated hours"),
        ({"date": "2026-11-01"}, "01:30", 3600, "dst_fold.*occurs twice"),
    ],
)
def test_with_window_rejects_a_window_that_would_not_load(
    dataset, overrides, start_time, duration_s, message
):
    """Each case is a scenario that loads, moved to a window that does not."""
    scenario = load(dataset, **overrides)

    with pytest.raises(ScenarioValidationError, match=message):
        with_window(scenario, start_time, duration_s, dataset)


def test_with_window_drops_the_old_fold_and_takes_a_new_one(dataset):
    repeated = load(dataset, date="2026-11-01", start_time="01:30", dst_fold=1)

    morning = with_window(repeated, "07:00", 3600, dataset)
    back = with_window(morning, "01:30", 3600, dataset, dst_fold=1)

    assert morning.dst_fold is None
    assert back == repeated


@pytest.mark.parametrize(
    ("name", "expected_date", "start"),
    [
        ("weekday_morning", date(2026, 10, 5), "07:00:00"),
        ("weekday_afternoon", date(2026, 10, 5), "16:00:00"),
        ("saturday_morning", date(2026, 10, 10), "10:00:00"),
        ("sunday_morning", date(2026, 10, 11), "10:00:00"),
    ],
)
def test_presets_choose_matching_saved_service_dates(
    dataset, name, expected_date, start
):
    dataset = replace(
        dataset,
        service_dates=(date(2026, 10, 5), date(2026, 10, 10), date(2026, 10, 11)),
    )
    scenario = resolve_preset(name, dataset)
    assert scenario.service_date == expected_date
    assert scenario.start_time.isoformat() == start
    assert scenario.duration_s == 3600
    assert scenario.interchanges == ("mcgill",)


def test_preset_settings_are_editable(dataset):
    scenario = resolve_preset(
        "weekday_morning",
        dataset,
        interchanges=("edouard_montpetit",),
        overrides={"date": "2026-10-06", "start_time": "08:00", "duration_s": 120},
    )
    assert scenario.service_date == date(2026, 10, 6)
    assert scenario.start_time.isoformat() == "08:00:00"
    assert scenario.duration_s == 120
    assert scenario.interchanges == ("edouard_montpetit",)


def test_rejects_invalid_preset_override(dataset):
    with pytest.raises(ScenarioValidationError, match="duration_s"):
        resolve_preset("weekday_morning", dataset, overrides={"duration_s": 0})


def test_rejects_unknown_preset(dataset):
    with pytest.raises(ScenarioValidationError, match="preset.*unknown"):
        resolve_preset("holiday", dataset)


def test_rejects_preset_without_representative_date(dataset):
    with pytest.raises(ScenarioValidationError, match="no date for this preset"):
        resolve_preset("sunday_morning", replace(dataset, service_dates=()))


def test_loaded_scenario_runs_reproducibly_with_existing_runner(
    dataset, tmp_path, build_streams, build_tiny_network
):
    scenario = load(dataset, duration_s=600, master_seed=123)
    first = run_scenario(
        scenario, build_streams, build_tiny_network, tmp_path / "first"
    )
    second = run_scenario(
        scenario, build_streams, build_tiny_network, tmp_path / "second"
    )
    assert first.summary.master_seed == 123
    assert first.summary.duration_s == 600
    assert first.summary.events_processed > 0
    assert first.events_path.read_bytes() == second.events_path.read_bytes()
    assert first.summary_path.read_bytes() == second.summary_path.read_bytes()


def test_scenario_selects_strategy_by_name(dataset):
    scenario = load(dataset, control={"strategy": "no_control"})
    assert scenario.control.strategy == "no_control"


def test_missing_control_uses_no_control(dataset):
    scenario = load(dataset)
    assert scenario.control.strategy == "no_control"


@pytest.mark.parametrize(
    ("control", "message"),
    [
        ({"strategy": "headway"}, "control.strategy: unknown strategy 'headway'"),
        ({"strategy": ""}, "control.strategy: unknown strategy ''"),
        ({"strategy": 5}, "control.strategy: unknown strategy 5"),
        ({"strategy": "no_control", "kappa": 1}, "control.kappa: unknown field"),
        ("no_control", "control: must be an object"),
    ],
)
def test_invalid_control_settings_name_the_field(dataset, control, message):
    with pytest.raises(ScenarioValidationError, match=message):
        load(dataset, control=control)


def test_unknown_strategy_error_lists_choices(dataset):
    with pytest.raises(
        ScenarioValidationError,
        match="choose adaptive, connection_protection, headway_regulation, "
        "no_control, rolling_horizon, schedule_based",
    ):
        load(dataset, control={"strategy": "schedule"})


def test_manifest_records_strategy_of_the_run(
    dataset, tmp_path, build_streams, build_tiny_network
):
    """Record a validated non-default selection rather than the runner's default."""
    scenario = load(dataset, duration_s=600, control={"strategy": "schedule_based"})
    result = run_scenario(scenario, build_streams, build_tiny_network, tmp_path)
    manifest = json.loads(result.manifest_path.read_text(encoding="utf-8"))
    assert manifest["control"]["strategy"] == "schedule_based"
    # The search settings are saved too, so each hold can be recalculated (#43)
    assert manifest["control"]["hold_search"] == {"step_s": 5.0, "max_hold_s": 60.0}


@pytest.mark.parametrize(
    ("kappas", "upper_bound"),
    [({"arrival_kappa": 0, "transfer_kappa": 0, "load_kappa": 0}, True), ({}, False)],
)
def test_manifest_labels_perfect_information_as_upper_bound(
    dataset, tmp_path, build_streams, build_tiny_network, kappas, upper_bound
):
    scenario = load(dataset, duration_s=600, control={"prediction_error": kappas})
    result = run_scenario(scenario, build_streams, build_tiny_network, tmp_path)
    manifest = json.loads(result.manifest_path.read_text(encoding="utf-8"))
    assert manifest["upper_bound"] is upper_bound
    expected = 0.0 if upper_bound else 1.0
    assert manifest["control"]["prediction_error"]["arrival_kappa"] == expected


@pytest.mark.parametrize("name", sorted(PRESET_SETTINGS))
def test_each_preset_carries_its_conditions_into_the_scenario(dataset, name):
    """#264: every preset sets the five run values and they pass validation."""
    dataset = replace(
        dataset,
        service_dates=(date(2026, 10, 5), date(2026, 10, 10), date(2026, 10, 11)),
    )
    preset = PRESET_SETTINGS[name]
    scenario = resolve_preset(name, dataset)
    assert scenario.parameters == ScenarioParameters(**preset["parameters"])
    assert scenario.operating_rules.max_hold_time == preset["max_hold_time"]
    assert preset["label"]


def test_bad_preset_max_hold_fails_when_the_preset_loads(dataset, monkeypatch):
    """#258: a maximum hold off the 5 s grid fails in resolve_preset, not mid-run."""
    broken = {**PRESET_SETTINGS["sunday_morning"], "max_hold_time": 999}
    monkeypatch.setitem(PRESET_SETTINGS, "sunday_morning", broken)
    dataset = replace(dataset, service_dates=(date(2026, 10, 11),))
    with pytest.raises(
        ScenarioValidationError, match=r"operating_rules\.max_hold_time"
    ):
        resolve_preset("sunday_morning", dataset)


def test_new_preset_needs_only_its_own_entry(dataset, monkeypatch):
    """A preset added to PRESET_SETTINGS alone resolves; its weekdays pick the date."""
    monkeypatch.setitem(
        PRESET_SETTINGS,
        "saturday_evening",
        {**PRESET_SETTINGS["saturday_morning"], "start_time": "19:00:00"},
    )
    dataset = replace(
        dataset,
        service_dates=(date(2026, 10, 5), date(2026, 10, 10), date(2026, 10, 11)),
    )
    scenario = resolve_preset("saturday_evening", dataset)
    assert scenario.service_date == date(2026, 10, 10)


def test_bad_preset_value_fails_with_the_field_name(dataset, monkeypatch):
    broken = {
        **PRESET_SETTINGS["weekday_morning"],
        "parameters": {"walking_mean_s": 10},
    }
    monkeypatch.setitem(PRESET_SETTINGS, "weekday_morning", broken)
    with pytest.raises(ScenarioValidationError, match=r"parameters\.walking_mean_s"):
        resolve_preset("weekday_morning", dataset)
