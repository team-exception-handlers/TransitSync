# AI contribution: 50% or more AI-generated
"""Results-view sections projected from a completed, cached simulation."""

from typing import Any, Self

from pydantic import BaseModel, ConfigDict, Field, computed_field, field_validator

from api.connection_time_distribution import (
    ConnectionTimeDistribution,
    compute_connection_time_distribution,
    observed_connection_times,
)
from api.passenger_metrics import PassengerMetrics
from api.passenger_outcomes import PassengerOutcome
from api.station_view import RunId, TimeSeriesResponse
from api.time_of_day import TimeOfDayBandMetrics, compute_time_of_day_metrics


def _time_of_day_from_cached_fields(data: dict[str, Any]) -> list[TimeOfDayBandMetrics]:
    """Build the required output from fields already validated by Pydantic."""
    return compute_time_of_day_metrics(
        data["passenger_outcomes"], start_clock_s=data["start_clock_s"]
    )


class RunResultsResponse(BaseModel):
    """Run-relative seconds and the local start clock anchor all chart data."""

    # Generated on read, so cached runs created without band metrics still work.
    model_config = ConfigDict(json_schema_serialization_defaults_required=True)

    run_id: RunId
    start_clock_s: float = Field(ge=0, allow_inf_nan=False)
    duration_s: float = Field(gt=0, allow_inf_nan=False)
    # Export metadata (#307) read from the run manifest (Task 1.1.7): the
    # resolved parameters and control settings, the master seed, and one
    # replication, since the API runs each scenario once.
    run_settings: dict[str, object]
    seed: int = Field(ge=0)
    replication_count: int = Field(ge=1)
    passenger_metrics: PassengerMetrics
    time_series: TimeSeriesResponse
    passenger_outcomes: list[PassengerOutcome]
    time_of_day_metrics: list[TimeOfDayBandMetrics] = Field(
        default_factory=_time_of_day_from_cached_fields,
        description="Time-band statistics, optionally narrowed to the requested band.",
    )

    @field_validator("passenger_outcomes")
    @classmethod
    def validate_connection_times(
        cls, outcomes: list[PassengerOutcome]
    ) -> list[PassengerOutcome]:
        observed_connection_times(outcomes)
        return outcomes

    @computed_field
    @property
    def connection_time_distribution(self) -> ConnectionTimeDistribution:
        return compute_connection_time_distribution(self.passenger_outcomes)

    def with_time_of_day_band(self, band: str | None) -> Self:
        """Narrow only this response's band list when the caller selected a band."""
        if band is None:
            return self
        # Keep the full response available for later reads of the same run.
        selected = [item for item in self.time_of_day_metrics if item.band == band]
        return self.model_copy(update={"time_of_day_metrics": selected})
