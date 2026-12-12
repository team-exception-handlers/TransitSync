// AI contribution: 50% or more AI-generated
/** Render one run's connection outcome statistics at the shared playback position. */
import { useId, useMemo } from "react";
import { buildPassengerMetricsTimeline, passengerMetricsAt } from "../lib/passenger-metrics";
import { usePlaybackStore } from "../store/usePlaybackStore";
import type { PassengerMetrics, StationViewData } from "../types/stationView";
import "./passenger-metrics-panel.css";

interface PassengerMetricsPanelProps {
  run: StationViewData;
  /** Final totals from the cached Results response, when available. */
  finalMetrics?: PassengerMetrics | null;
  /** Compare gives each run its own heading and card. */
  embedded?: boolean;
}

// Both scenarios use the same precision even when they have different sample sizes.
const count = new Intl.NumberFormat("en-CA", { maximumFractionDigits: 0 });
const seconds = new Intl.NumberFormat("en-CA", { minimumFractionDigits: 1, maximumFractionDigits: 1 });

/** Keep a measured zero distinct from an average with no observations yet. */
function duration(value: number | null): string {
  return value === null ? "—" : `${seconds.format(value)} s`;
}

/**
 * Share labels, order, and units across Results and both Compare scenarios.
 * Some older runs have final totals alone. Seeking to their end reveals them.
 */
export function PassengerMetricsPanel({
  run, finalMetrics, embedded = false,
}: Readonly<PassengerMetricsPanelProps>) {
  const headingId = useId();
  const hasOutcomes = run.passenger_outcomes !== undefined;
  const timeline = useMemo(() => buildPassengerMetricsTimeline(run), [run]);
  // Subscribe to the last observed statistics so frames between passenger events
  // can reuse the same snapshot. At the run end, prefer the API aggregates.
  const metrics = usePlaybackStore((state) => {
    const time_s = state.currentTime_s;
    const completed = time_s >= run.duration_s ? finalMetrics ?? run.passenger_metrics : undefined;
    return completed ?? (hasOutcomes ? passengerMetricsAt(timeline, time_s) : null);
  });

  if (!hasOutcomes && !finalMetrics && !run.passenger_metrics) return null;
  // In Compare the scenario name is already a heading above these metrics.
  const Heading = embedded ? "h3" : "h2";
  return (
    <section aria-labelledby={headingId} className={embedded ? "passenger-metrics" : "panel passenger-metrics"}>
      <Heading id={headingId}>Connection outcomes</Heading>
      {metrics ? (
        <dl className="passenger-metrics-values">
          <div><dt>Total passengers affected</dt><dd>{count.format(metrics.total_affected_passengers)}</dd></div>
          <div><dt>Successful connections</dt><dd>{count.format(metrics.successful_connections)}</dd></div>
          <div><dt>Missed connections</dt><dd>{count.format(metrics.missed_connections)}</dd></div>
          <div><dt>Average transfer time</dt><dd>{duration(metrics.average_transfer_time_s)}</dd></div>
          <div><dt>Average passenger delay</dt><dd>{duration(metrics.average_passenger_delay_s)}</dd></div>
        </dl>
      ) : (
        <p>Seek to the end of the run to see its totals.</p>
      )}
    </section>
  );
}
