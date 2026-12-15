// AI contribution: 50% or more AI-generated
/** Sample GET /simulation/sensitivity/mcgill responses for the Task 9.1.1 tests. */

/** A point where `made` of 50 affected passengers connected. */
export const point = (value: number, made: number | null) => ({
  parameter_value: value,
  successful_connection_rate: made === null ? null : made / 50 * 100,
  successful_connections: made ?? 0,
  total_affected_passengers: made === null ? 0 : 50,
});

/** McGill-shaped response: the baseline makes 40 of 50 connections (80%). */
export function sensitivityResponse() {
  return {
    connection_id: "mcgill",
    metric: "successful_connection_rate",
    metric_unit: "percent",
    parameters: [
      {
        rank: 1, parameter: "walking_mean_s", unit: "seconds",
        classification: "assumed", source_name: "Team estimate", source_link: "",
        low: point(110, 45), default: point(120, 40), high: point(130, 30), effect: 30,
      },
      {
        rank: 2, parameter: "transfer_volume", unit: "passengers per REM train",
        classification: "estimated", source_name: "REM counts",
        source_link: "https://example.org/rem",
        low: point(40, 42), default: point(60, 40), high: point(80, 38), effect: 8,
      },
    ],
  };
}
