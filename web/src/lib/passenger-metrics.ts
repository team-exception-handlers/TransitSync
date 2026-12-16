// AI contribution: 50% or more AI-generated
/** Validate API totals and derive the same passenger metrics along the playback timeline. */
import type { PassengerMetrics, StationViewData } from "../types/station-view";
import { missedAt } from "./comparison-stats";

/** Check counts and nullable durations before displaying them from a run response. */
export function isPassengerMetrics(value: unknown): value is PassengerMetrics {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const metrics = value as PassengerMetrics;
  const counts = [metrics.total_affected_passengers, metrics.successful_connections, metrics.missed_connections];
  const averages = [metrics.average_transfer_time_s, metrics.average_passenger_delay_s];
  return counts.every((count) => Number.isSafeInteger(count) && count >= 0)
    && metrics.successful_connections + metrics.missed_connections <= metrics.total_affected_passengers
    && averages.every((seconds) => seconds === null || (Number.isFinite(seconds) && seconds >= 0));
}

type Metric = "affected" | "made" | "missed" | "transfer" | "delay";
type Observation = { time_s: number; metric: Metric; value: number };
type Snapshot = { time_s: number; metrics: PassengerMetrics };

// Reuse the same result before the first observation so the panel can stay idle.
const EMPTY_METRICS: PassengerMetrics = {
  total_affected_passengers: 0,
  successful_connections: 0,
  missed_connections: 0,
  average_transfer_time_s: null,
  average_passenger_delay_s: null,
};

/**
 * Record when each metric becomes observable. Transfers start at alighting,
 * take a measurable time at boarding, and are made when the train leaves.
 * For a miss, the delay is only known after the later train leaves.
 */
function observationsFor(run: StationViewData): Observation[] {
  const observations: Observation[] = [];
  for (const passenger of run.passenger_outcomes ?? []) {
    observations.push({ time_s: passenger.alighting_s, metric: "affected", value: 1 });
    // At the end, include outcomes the API classified without a departure in the recording.
    const departure_s = passenger.departure_s ?? run.duration_s;
    if (passenger.status === "made") {
      observations.push({ time_s: departure_s, metric: "made", value: 1 });
    } else if (passenger.status === "missed") {
      const time_s = missedAt(run, passenger)?.time_s ?? run.duration_s;
      observations.push({ time_s, metric: "missed", value: 1 });
    }
    if (passenger.transfer_time_s !== null && passenger.boarding_s !== null) {
      observations.push({ time_s: passenger.boarding_s, metric: "transfer", value: passenger.transfer_time_s });
    }
    if (passenger.delay_s !== null) {
      observations.push({ time_s: departure_s, metric: "delay", value: passenger.delay_s });
    }
  }
  return observations;
}

/**
 * Build cumulative snapshots once per run, in seconds from its start. Group
 * simultaneous observations so a seek shows all changes at that timestamp.
 * Keep separate sample counts because boarding and departure reveal different averages.
 */
export function buildPassengerMetricsTimeline(run: StationViewData): Snapshot[] {
  const observations = observationsFor(run).sort((a, b) => a.time_s - b.time_s);
  const counts = { affected: 0, made: 0, missed: 0, transfer: 0, delay: 0 };
  const sums = { ...counts };
  const snapshots: Snapshot[] = [];
  // Count zero-second samples in the denominator alongside positive durations.
  // A passenger who never boards or departs provides only the counts observed so far.
  for (const [index, { time_s, metric, value }] of observations.entries()) {
    counts[metric] += 1;
    sums[metric] += value;
    if (observations[index + 1]?.time_s === time_s) continue;
    snapshots.push({ time_s, metrics: {
      total_affected_passengers: counts.affected,
      successful_connections: counts.made,
      missed_connections: counts.missed,
      average_transfer_time_s: counts.transfer ? sums.transfer / counts.transfer : null,
      average_passenger_delay_s: counts.delay ? sums.delay / counts.delay : null,
    } });
  }
  return snapshots;
}

/** Find the latest snapshot at or before playback time, including on backward seeks. */
export function passengerMetricsAt(snapshots: readonly Snapshot[], time_s: number): PassengerMetrics {
  let start = 0;
  let end = snapshots.length;
  while (start < end) {
    const middle = Math.floor((start + end) / 2);
    if (snapshots[middle].time_s <= time_s) start = middle + 1;
    else end = middle;
  }
  return snapshots[start - 1]?.metrics ?? EMPTY_METRICS;
}
