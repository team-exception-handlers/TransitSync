# AI contribution: 50% or more AI-generated
"""A real run takes the compiled keyed-draw path for every decision (#414).

If the run's draw stopped matching what ``interleaved_normals`` accepts (for
example if the API wrapped ``partial(streams.keyed_normal, name)`` some other
way), prediction errors would quietly fall back to one Python call per value.
The numbers would stay identical, so only the full-day timing would show it.
This test goes through the API exactly as a user request does and fails if
any decision skipped the compiled draws.
"""

from dataclasses import replace

import pytest
from fastapi.testclient import TestClient

import api.simulation_run as simulation_run
import simulator.engine.compiled_keys as compiled_keys
from api.main import create_app


@pytest.fixture
def short_run(monkeypatch):
    """Keep the real network, seed and settings; only shorten the scenario.

    Five minutes holds several departures at McGill, so several decisions,
    each seeing the whole day's train population.
    """
    original = simulation_run.SimulationRunService._load_scenario

    def load(service, *args, **kwargs):
        return replace(original(service, *args, **kwargs), duration_s=300)

    monkeypatch.setattr(simulation_run.SimulationRunService, "_load_scenario", load)


def test_every_decision_in_a_real_run_uses_the_compiled_draws(short_run, monkeypatch):
    """Record each call's result; None would mean the Python fallback ran."""
    real = compiled_keys.interleaved_normals
    results = []

    def spy(*args, **kwargs):
        draws = real(*args, **kwargs)
        results.append(draws)
        return draws

    # prediction_error imports the function when each decision draws, so
    # patching the module attribute reaches the run
    monkeypatch.setattr(compiled_keys, "interleaved_normals", spy)
    request = {
        "connection_id": "mcgill-rem-green",
        "strategy": "no_control",
        "max_hold_time": 300,
    }
    # No ``with`` block: the app's startup hook would start the background
    # sensitivity sweep, whose runs would also reach the spy and slow the test
    response = TestClient(create_app()).post("/simulation/run", json=request)
    response.raise_for_status()
    assert results, "no decision reached the compiled draw path"
    assert all(draws is not None for draws in results)
    # Each decision draws a load for every train, so far more than one value
    assert min(len(draws) for draws in results) >= 32
