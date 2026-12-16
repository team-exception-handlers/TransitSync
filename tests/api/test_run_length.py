# AI contribution: 50% or more AI-generated
"""Run length choice for API runs (US-8.1, Task 8.1.3, #452)."""

from datetime import time

import pytest
from pydantic import ValidationError

from api.network_data import dataset_metadata, load_reference_network
from api.run_length import FULL_DAY_DURATION_S, apply_run_length
from api.simulation_run import SCENARIO_PATHS, SimulationRunRequest
from api.time_utils import scenario_start_clock_s
from simulator.scenario import (
    ScenarioValidationError,
    load_scenario_file,
    resolve_preset,
)

NETWORK = load_reference_network()
DATASET = dataset_metadata(NETWORK)


def mcgill_scenario():
    return load_scenario_file(SCENARIO_PATHS["mcgill"], {DATASET.dataset_id: DATASET})


def test_one_hour_keeps_the_scenario_unchanged():
    scenario = mcgill_scenario()

    assert apply_run_length(scenario, "one_hour", DATASET) is scenario


def test_full_day_runs_from_0530_to_0200_and_keeps_the_rest():
    scenario = mcgill_scenario()

    full_day = apply_run_length(scenario, "full_day", DATASET)

    assert full_day.start_time == time(5, 30)
    assert full_day.duration_s == FULL_DAY_DURATION_S == 73800
    assert full_day.service_date == scenario.service_date
    assert full_day.master_seed == scenario.master_seed
    assert full_day.parameters == scenario.parameters


def test_full_day_keeps_a_presets_conditions():
    preset = resolve_preset(
        "weekday_afternoon", DATASET, interchanges=("edouard_montpetit",)
    )

    full_day = apply_run_length(preset, "full_day", DATASET)

    assert full_day.parameters == preset.parameters
    assert full_day.operating_rules == preset.operating_rules
    assert full_day.interchanges == ("edouard_montpetit",)


@pytest.mark.parametrize("service_date", DATASET.service_dates)
def test_full_day_window_holds_every_train_of_the_service_day(service_date):
    """Every visit is inside 05:30 (19800 s) to 02:00 the next day (93600 s)."""
    full_day = apply_run_length(mcgill_scenario(), "full_day", DATASET)
    start_s = scenario_start_clock_s(full_day)
    end_s = start_s + full_day.duration_s

    visits = [
        visit for trip in NETWORK.trips_for_date(service_date) for visit in trip.visits
    ]

    assert (start_s, end_s) == (19800, 93600)
    assert min(visit.arrival_s for visit in visits) >= start_s
    assert max(visit.departure_s for visit in visits) < end_s


def test_full_day_still_goes_through_the_scenario_check():
    """A window past the dataset's last day is rejected after widening."""
    last_day = resolve_preset("sunday_morning", DATASET)
    assert last_day.service_date == DATASET.coverage_end

    with pytest.raises(ScenarioValidationError, match="dataset coverage"):
        apply_run_length(last_day, "full_day", DATASET)


def test_request_defaults_to_one_hour_and_keeps_its_old_run_id():
    default = SimulationRunRequest(connection_id="mcgill-rem-green")
    explicit = SimulationRunRequest(
        connection_id="mcgill-rem-green", run_length="one_hour"
    )
    full_day = SimulationRunRequest(
        connection_id="mcgill-rem-green", run_length="full_day"
    )

    assert default.run_length == "one_hour"
    assert "run_length" not in default.model_dump_json(exclude={"run_length"})
    assert default.run_id == explicit.run_id
    assert full_day.run_id != default.run_id


def test_request_rejects_an_unknown_run_length():
    with pytest.raises(ValidationError, match="run_length"):
        SimulationRunRequest(connection_id="mcgill-rem-green", run_length="week")
