# AI contribution: 50% or more AI-generated
"""Tests for the startup check that joins station layouts to the topology.

The API builds the simulator's station topology (``simulator/network.py``)
when it starts and checks every selectable connection against it. The
expected corridors are written out by hand, so a wrong join cannot pass by
comparing the config with itself.
"""

import pytest

from api.network_data import check_transfer_topology, load_reference_network
from api.simulation_run import SimulationRunService
from api.station_layout import Connection, load_station_layouts


def _mcgill_connection(**changes: str) -> Connection:
    """Return the McGill demo connection with some fields replaced."""
    connection = load_station_layouts()["mcgill"].connections[0]
    return connection.model_copy(update=changes)


def test_every_demo_connection_uses_its_interchange_corridor():
    layouts = load_station_layouts()
    connections = [c for layout in layouts.values() for c in layout.connections]

    topology = check_transfer_topology(load_reference_network(), connections)

    # One corridor per interchange, each joining both REM and both Metro
    # platforms of that interchange.
    assert topology.corridors["mcgill"].rem_platform_ids == (
        "rem_mcgill_0",
        "rem_mcgill_1",
    )
    assert topology.corridors["mcgill"].metro_platform_ids == (
        "green_mcgill_0",
        "green_mcgill_1",
    )
    expected = {
        "gare_centrale_bonaventure-rem-orange": "gare_centrale_bonaventure",
        "mcgill-rem-green": "mcgill",
        "edouard_montpetit-rem-blue": "edouard_montpetit",
    }
    found = {
        c.id: topology.corridor_for(c.from_platform_id, c.to_platform_id)
        for c in connections
    }
    assert {key: corridor.interchange_id for key, corridor in found.items()} == (
        expected
    )


def test_connection_between_two_rem_platforms_is_refused():
    connection = _mcgill_connection(to_platform_id="rem_mcgill_1")

    with pytest.raises(ValueError, match="'mcgill-rem-green'.*do not share"):
        check_transfer_topology(load_reference_network(), [connection])


def test_connection_across_two_interchanges_is_refused():
    connection = _mcgill_connection(to_platform_id="blue_edouard_montpetit_0")

    with pytest.raises(ValueError, match="'mcgill-rem-green'.*do not share"):
        check_transfer_topology(load_reference_network(), [connection])


def test_unknown_platform_is_reported_with_its_connection():
    connection = _mcgill_connection(from_platform_id="rem_mcgill_9")

    with pytest.raises(ValueError, match="'mcgill-rem-green'.*'rem_mcgill_9'"):
        check_transfer_topology(load_reference_network(), [connection])


def test_run_service_does_not_start_with_a_connection_off_the_corridor():
    layout = load_station_layouts()["mcgill"]
    bad = _mcgill_connection(to_platform_id="rem_mcgill_1")
    broken = layout.model_copy(update={"connections": [bad]})

    with pytest.raises(ValueError, match="do not share"):
        SimulationRunService({"mcgill": broken})
