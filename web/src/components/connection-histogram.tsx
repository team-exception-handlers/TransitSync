// AI contribution: 50% or more AI-generated
/**
 * Completed-transfer histogram and exact percentile positions.
 * SVG coordinates share one seconds scale for bars, ticks, and markers.
 */
import { formatDuration } from "../lib/comparison-stats";
import "./connection-histogram.css";
import {
  sameConnectionBins,
  type ConnectionDistribution,
} from "../lib/connection-distribution";

/** Map the API's seconds range onto the plot's 540-pixel horizontal extent. */
const position = (seconds: number, end_s: number) =>
  60 + seconds / end_s * 540;

interface HistogramProps {
  data: ConnectionDistribution;
  label?: string;
  comparison?: {
    data: ConnectionDistribution;
    label: string;
  };
}

/** Render API statistics without rounding values used for chart geometry. */
export function ConnectionHistogram(
   { data, label = "Selected strategy", comparison }: Readonly<HistogramProps>,
) {
  // Preserve the single-run chart if a caller supplies incompatible boundaries.
  const compatible = !comparison || sameConnectionBins(data, comparison.data);
  const overlay = compatible ? comparison : undefined;
  const end_s = data.bins[data.bins.length - 1].upper_s;
  const endMinutes = end_s / 60;
  const ticks = Array.from({ length: 6 }, (_, index) => end_s * index / 5);
  const maximum = Math.max(
    1,
    ...data.bins.map((bin) => bin.count),
    ...(overlay?.data.bins.map((bin) => bin.count) ?? []),
  );
  const counts = [...new Set([0, Math.ceil(maximum / 2), maximum])];
  const markers = [
    { label: "Median (P50)", value: data.median_s, color: "#16191d" },
    { label: "P95", value: data.p95_s, color: "#0b6e69" },
  ];

  return (
    <section className="panel connection-histogram" aria-label="Connection time distribution">
      <h2>Distribution of connection times</h2>
      <p>Completed transfers · {data.observed_count} passengers in {label}</p>
      {!compatible && (
        <p role="alert">Comparison unavailable: histogram bins differ.</p>
      )}
      {overlay && (
        <>
          <ul className="histogram-legend" aria-label="Strategy legend">
            <li className="histogram-selected">{label}</li>
            <li className="histogram-baseline">{overlay.label}</li>
          </ul>
          <p>Percentile markers describe {label}.</p>
        </>
      )}
      <svg viewBox="0 0 640 290" role="img" aria-label="Completed transfer histogram">
        <title>Passenger counts by connection time, from zero to {endMinutes} minutes</title>
        <text x="60" y="18">Passengers</text>
        {counts.map((count) => {
          const y = 230 - count / maximum * 180;
          return (
            <g key={count}>
              <line x1="60" x2="600" y1={y} y2={y} stroke="#e4e6e1" />
              <text x="52" y={y + 4} textAnchor="end">{count}</text>
            </g>
          );
        })}
        {overlay?.data.bins.map((bin) => {
          const height = bin.count / maximum * 180;
          return (
            <rect key={bin.lower_s} data-series="comparison"
              x={position(bin.lower_s, end_s)} y={230 - height}
              width={position(bin.upper_s, end_s) - position(bin.lower_s, end_s)}
              height={height} fill="#b9bdb6" stroke="#5b6168"
              strokeDasharray="3 2" strokeWidth="1">
              <title>
                {overlay.label}: {bin.lower_s / 60}–{bin.upper_s / 60} min:
                {" "}{bin.count} passengers
              </title>
            </rect>
          );
        })}
        {data.bins.map((bin) => {
          const height = bin.count / maximum * 180;
          const width = position(bin.upper_s, end_s) - position(bin.lower_s, end_s);
          const inset = overlay ? width * 0.2 : 0;
          return (
            <rect key={bin.lower_s} data-series="selected"
              x={position(bin.lower_s, end_s) + inset} y={230 - height}
              width={width - inset * 2} height={height}
              fill="#0b6e69" stroke="#fff" strokeWidth="0.5">
              <title>{bin.lower_s / 60}–{bin.upper_s / 60} min: {bin.count} passengers</title>
            </rect>
          );
        })}
        <path d="M60 50V230H600" fill="none" stroke="#5b6168" />
        {ticks.map((seconds) => (
          <text key={seconds} x={position(seconds, end_s)} y="251" textAnchor="middle">
            {(seconds / 60).toLocaleString(undefined, { maximumFractionDigits: 2 })}
          </text>
        ))}
        <text x="330" y="278" textAnchor="middle">Connection time (minutes)</text>
        {markers.map(({ label, value, color }, index) => {
          if (value === null) return null;
          const outside = value > end_s;
          const markerX = position(Math.min(value, end_s), end_s);
          return (
            <g key={label}>
              <line data-percentile={label} x1={markerX} x2={markerX}
                y1="50" y2="230" stroke={color} strokeWidth="2"
                strokeDasharray={index === 0 ? "5 3" : "2 3"} />
              <text x={markerX} y={32 + index * 15}
                  textAnchor={markerX > 546 ? "end" : "start"} fill={color}>
                  {outside ? `${label} > ${endMinutes} min` : label}
              </text>
            </g>
          );
        })}
      </svg>
      {markers.map(({ label, value }) => (
        <p key={label}>
          {label}: {value === null ? "—" : formatDuration(value)}
          {value !== null && value > end_s && ` (outside 0-${endMinutes} min range)`}
        </p>
      ))}
      {data.observed_count === 0 && <p>No completed transfers.</p>}
      <p>Over {endMinutes} min: {data.overflow_count} passengers</p>
      <p>
        Incomplete transfers: {data.incomplete_count}. These are excluded;
        unfinished transfers can make the observed distribution appear more favorable.
      </p>
      {overlay && (
        <p>
          {overlay.label}: {overlay.data.observed_count} completed transfers;
          {" "}median {overlay.data.median_s === null
          ? "-" : formatDuration(overlay.data.median_s)};
          {" "}P95 {overlay.data.p95_s === null
          ? "-" : formatDuration(overlay.data.p95_s)};
          {" "}{overlay.data.overflow_count} over {endMinutes} min;
          {" "}{overlay.data.incomplete_count} incomplete.
        </p>
      )}
    </section>
  );
}