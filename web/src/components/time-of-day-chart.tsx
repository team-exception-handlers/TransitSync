// AI contribution: 50% or more AI-generated
/**
 * Compare the selected passenger statistic across the active run's six periods.
 * The run results already include aggregate counts and averages, so changing
 * the statistic just changes which values the chart reads.
 */
import { useState } from "react";
import { formatDuration } from "../lib/comparison-stats";
import {
  BAND_LABELS, formatServiceClock, type TimeOfDayBand, type TimeOfDayResults,
} from "../lib/time-of-day-results";
import "./time-of-day-chart.css";

const STATISTICS = {
  successful_connections: { label: "Successful connections", duration: false },
  missed_connections: { label: "Missed connections", duration: false },
  total_affected_passengers: { label: "Transferring passengers", duration: false },
  average_transfer_time_s: { label: "Average transfer time", duration: true },
  average_passenger_delay_s: { label: "Average passenger delay", duration: true },
} as const;
type Statistic = keyof typeof STATISTICS;
const STATISTIC_KEYS = Object.keys(STATISTICS) as Statistic[];

/**
 * Intersect the service period with the actual run window. This lets a one-hour
 * run label partial periods using the times that were simulated. A transfer at
 * the final instant can still populate a period that starts at the run end.
 */
function chartRow(band: TimeOfDayBand, run: TimeOfDayResults, statistic: Statistic) {
  const start = Math.max(band.start_clock_s, run.start_clock_s);
  const end = Math.min(band.end_clock_s ?? run.end_clock_s, run.end_clock_s);
  const inRun = start < end || (start === end && band.passenger_metrics.total_affected_passengers > 0);
  return {
    band: band.band,
    inRun,
    metrics: band.passenger_metrics,
    value: inRun ? band.passenger_metrics[statistic] : null,
    range: inRun ? `${formatServiceClock(start)}–${formatServiceClock(end)}` : "Outside run",
  };
}

/** Keep missing averages visible as text while genuine zero values stay numeric. */
function formatValue(value: number | null, statistic: Statistic): string {
  if (value === null) return "—";
  return STATISTICS[statistic].duration ? formatDuration(value) : value.toLocaleString();
}

/**
 * Each row pairs a bar with text so exact values are available without hover.
 * All rows use the same scale for the selected statistic, including when the
 * selector switches from passenger counts to elapsed seconds.
 */
export function TimeOfDayChart({ data }: Readonly<{ data: TimeOfDayResults }>) {
  const [statistic, setStatistic] = useState<Statistic>("successful_connections");
  const [bandFilter, setBandFilter] = useState<TimeOfDayBand["band"] | "">("");
  const rows = data.bands.map((band) => chartRow(band, data, statistic));
  const selected = rows.find((row) => row.band === bandFilter && row.inRun);
  // Bars keep the full-run scale when comparing one period with another.
  const max = Math.max(1, ...rows.map((row) => row.value ?? 0));
  return (
    <section className="panel time-of-day-chart" aria-label="Results by time of day">
      <div className="time-of-day-heading">
        <div>
          <h2>Results by time of day</h2>
          <p>Run window {formatServiceClock(data.start_clock_s)}–{formatServiceClock(data.end_clock_s)}</p>
        </div>
        <div className="time-of-day-controls">
          <label className="time-of-day-statistic">
            {"Time band"}
            <select
              value={selected?.band ?? ""}
              onChange={(event) => setBandFilter(event.target.value as typeof bandFilter)}
            >
              <option value="">All periods</option>
              {rows.map(({ band, inRun }) => (
                <option value={band} key={band} disabled={!inRun}>{BAND_LABELS[band]}</option>
              ))}
            </select>
          </label>
          <label className="time-of-day-statistic">
            {"Statistic"}
            <select value={statistic} onChange={(event) => setStatistic(event.target.value as Statistic)}>
              {STATISTIC_KEYS.map((key) => <option value={key} key={key}>{STATISTICS[key].label}</option>)}
            </select>
          </label>
        </div>
      </div>
      <ol className="time-of-day-bars" aria-label={STATISTICS[statistic].label}>
        {(selected ? [selected] : rows).map(({ band, range, value }) => (
          <li key={band}>
            <span className="time-of-day-period"><strong>{BAND_LABELS[band]}</strong><small>{range}</small></span>
            <span className="time-of-day-track" aria-hidden="true">
              <span style={{ width: `${(value ?? 0) / max * 100}%` }} />
            </span>
            <span className="time-of-day-value">{formatValue(value, statistic)}</span>
          </li>
        ))}
      </ol>
      {selected && (
        <section className="time-of-day-details" aria-label={`${BAND_LABELS[selected.band]} statistics`}>
          <h3>{BAND_LABELS[selected.band]} statistics</h3>
          <dl>{STATISTIC_KEYS.map((key) => (
            <div key={key}>
              <dt>{STATISTICS[key].label}</dt>
              <dd>{formatValue(selected.metrics[key], key)}</dd>
            </div>
          ))}</dl>
        </section>
      )}
    </section>
  );
}
