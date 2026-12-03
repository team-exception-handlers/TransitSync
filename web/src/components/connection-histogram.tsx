// AI contribution: 50% or more AI-generated
/**
 * Completed-transfer histogram and exact percentile positions.
 * SVG coordinates share one seconds scale for bars, ticks, and markers.
 */
import { formatDuration } from "../lib/comparisonStats";
import type { ConnectionDistribution } from "../store/use-connection-distribution-store";
import "./connection-histogram.css";

/** Map 0–600 seconds onto the plot's 540-pixel horizontal extent. */
const position = (seconds: number) => 60 + seconds * 0.9;

/** Render API statistics without rounding values used for chart geometry. */
export function ConnectionHistogram(
  { data }: Readonly<{ data: ConnectionDistribution }>,
) {
  const maximum = Math.max(1, ...data.bins.map((bin) => bin.count));
  const counts = [...new Set([0, Math.ceil(maximum / 2), maximum])];
  const markers = [
    { label: "Median (P50)", value: data.median_s, color: "#16191d" },
    { label: "P95", value: data.p95_s, color: "#0b6e69" },
  ];

  return (
    <section className="panel connection-histogram" aria-label="Connection time distribution">
      <h2>Distribution of connection times</h2>
      <p>Completed transfers · {data.observed_count} passengers</p>
      <svg viewBox="0 0 640 290" role="img" aria-label="Completed transfer histogram">
        <title>Passenger counts by connection time, from zero to ten minutes</title>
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
        {data.bins.map((bin) => {
          const height = bin.count / maximum * 180;
          return (
            <rect key={bin.lower_s} x={position(bin.lower_s)} y={230 - height}
              width={position(bin.upper_s) - position(bin.lower_s)} height={height}
              fill="#0b6e69" stroke="#fff" strokeWidth="0.5">
              <title>{bin.lower_s / 60}–{bin.upper_s / 60} min: {bin.count} passengers</title>
            </rect>
          );
        })}
        <path d="M60 50V230H600" fill="none" stroke="#5b6168" />
        {[0, 120, 240, 360, 480, 600].map((seconds) => (
          <text key={seconds} x={position(seconds)} y="251" textAnchor="middle">
            {seconds / 60}
          </text>
        ))}
        <text x="330" y="278" textAnchor="middle">Connection time (minutes)</text>
        {markers.map(({ label, value, color }, index) => {
          if (value === null || value > 600) return null;
          return (
            <g key={label}>
              <line data-percentile={label} x1={position(value)} x2={position(value)}
                y1="50" y2="230" stroke={color} strokeWidth="2"
                strokeDasharray={index === 0 ? "5 3" : "2 3"} />
              <text x={position(value)} y={32 + index * 15}
                textAnchor={value > 540 ? "end" : "start"} fill={color}>
                {label}
              </text>
            </g>
          );
        })}
      </svg>
      {markers.map(({ label, value }) => (
        <p key={label}>
          {label}: {value === null ? "—" : formatDuration(value)}
          {value !== null && value > 600 && " (outside 0–10 min range)"}
        </p>
      ))}
      {data.observed_count === 0 && <p>No completed transfers.</p>}
      <p>Over 10 min: {data.overflow_count} passengers</p>
      <p>
        Incomplete transfers: {data.incomplete_count}. These are excluded;
        unfinished transfers can make the observed distribution appear more favorable.
      </p>
    </section>
  );
}