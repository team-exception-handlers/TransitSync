# AI contribution: 50% or more AI-generated
"""Load the immutable reference network and describe its scenario coverage.

At startup the API also builds the simulator's station topology from the same
network and checks that every selectable transfer joins a REM platform and a
Metro platform of one interchange, so a bad layout stops the app early.
"""

from collections.abc import Iterable, Mapping
from functools import lru_cache
from pathlib import Path

from api.station_layout import Connection
from simulator.network import Network, build_network
from simulator.network_config import NetworkConfig, load_network
from simulator.scenario import DatasetMetadata
from simulator.timetable import Platform as TimetablePlatform
from simulator.timetable import ScheduledTrip

CONFIG_ROOT = Path(__file__).resolve().parents[1] / "config"
NETWORK_PATH = CONFIG_ROOT / "reference_network" / "network.json"
DATASET_ID = "reference-network"


@lru_cache(maxsize=1)
def load_reference_network() -> NetworkConfig:
    """Load committed schedules once per API process."""
    return load_network(NETWORK_PATH)


def check_transfer_topology(
    network: NetworkConfig, connections: Iterable[Connection]
) -> Network:
    """Build the station topology and check each connection uses one corridor.

    ``build_network`` rejects an interchange without exactly one REM and one
    Metro line in both directions. Each selectable connection must then join
    platforms that share that interchange's corridor; anything else raises
    ValueError naming the connection, before the API serves a request.
    """
    topology = build_network(network)
    for connection in connections:
        endpoints = (connection.from_platform_id, connection.to_platform_id)
        try:
            corridor = topology.corridor_for(*endpoints)
        except KeyError as error:
            # An unknown platform ID is a layout error, reported like the others.
            message = f"connection {connection.id!r}: {error.args[0]}"
            raise ValueError(message) from error
        if corridor is None:
            raise ValueError(
                f"connection {connection.id!r}: platforms {endpoints[0]!r} and "
                f"{endpoints[1]!r} do not share a REM-Metro transfer corridor"
            )
    return topology


def dataset_metadata(network: NetworkConfig) -> DatasetMetadata:
    """Describe the reference network's service dates and interchange coverage."""
    platforms = {platform.platform_id: platform for platform in network.platforms}
    service_ends = {platform.interchange_id: 0 for platform in network.platforms}
    for trips in network.schedules.values():
        for trip in trips:
            _record_trip_service_end(trip, platforms, service_ends)
    service_dates = tuple(sorted(network.schedules))
    return DatasetMetadata(
        dataset_id=DATASET_ID,
        coverage_start=min(service_dates),
        coverage_end=max(service_dates),
        service_day_end_s_by_interchange=service_ends,
        interchange_ids=frozenset(service_ends),
        service_dates=service_dates,
    )


def _record_trip_service_end(
    trip: ScheduledTrip,
    platforms: Mapping[str, TimetablePlatform],
    service_ends: dict[str, int],
) -> None:
    """Update each interchange horizon using absolute scheduled seconds."""
    for visit in trip.visits:
        interchange_id = platforms[visit.platform_id].interchange_id
        service_ends[interchange_id] = max(
            service_ends[interchange_id], visit.departure_s
        )
