// AI contribution: 50% or more AI-generated
/** A three-band run with a zero delay, a positive delay and an empty period. */
import type { TimeOfDayBand } from "../../src/lib/time-of-day-results";

export function timeOfDayPayload() {
  const periods: [TimeOfDayBand["band"], number, number | null, number, number, number | null][] = [
    ["early", 0, 21600, 0, 0, null],
    ["am", 21600, 32400, 4, 0, 0],
    ["midday", 32400, 54000, 8, 3, 45],
    ["pm", 54000, 64800, 0, 0, null],
    ["evening", 64800, 75600, 0, 0, null],
    ["late", 75600, null, 0, 0, null],
  ];
  const bands = periods.map(([band, start, end, caught, missed, delay]) => ({
    band, start_clock_s: start, end_clock_s: end,
    passenger_metrics: {
      successful_connections: caught, missed_connections: missed,
      total_affected_passengers: caught + missed,
      average_transfer_time_s: delay === null ? null : 60,
      average_passenger_delay_s: delay,
    },
  }));
  return { start_clock_s: 30600, duration_s: 28800, time_of_day_metrics: bands };
}
