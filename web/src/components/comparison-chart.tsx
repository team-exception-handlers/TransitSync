// AI contribution: 50% or more AI-generated
/**
 * Holding versus no-holding transfer delay on one chart (US-6.2, #275).
 *
 * The component only draws the points it is given, so the single-seed pair
 * used now and the replicated averages from #279/#280 can feed it alike.
 * Both lines share one time axis (minutes) and one delay axis (seconds). The
 * legend is plain HTML outside the SVG so screen readers can read it.
 */
import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

import { COMPARISON_BUCKET_S, type ComparisonPoint } from "../lib/comparison-series";
// Time formats, tick spacing and axis colours shared with the station view's delay chart
import {
  CHART_AXIS_TICK,
  CHART_GRID_STROKE,
  formatElapsedMinutes,
  formatElapsedTime,
  timeAxisTicks,
} from "../lib/delay-series";
import { type ChartSeries, comparisonChartSeries } from "./comparison-chart-series";
import "./comparison-chart.css";

// "1 passenger" or "3 passengers"
function passengers(count: number): string {
  return `${count} ${count === 1 ? "passenger" : "passengers"}`;
}

// One tooltip line: the strategy's average delay and how many passengers it covers.
// The count is shown so a bucket averaged over one passenger is not over-read, and
// those still waiting at run end are named, since the average leaves them out
function tooltipLine(point: ComparisonPoint, series: ChartSeries): string {
  const delay_s = point[series.delayKey];
  const count = point[series.countKey];
  const waiting = point[series.waitingKey];
  const stillWaiting = waiting > 0 ? ` · ${waiting} still waiting at run end` : "";
  // A known average comes first; the waiting count follows it when there is one
  if (delay_s !== null) return `${series.label}: ${delay_s.toFixed(1)} s · ${passengers(count)}${stillWaiting}`;
  if (waiting === 0) return `${series.label}: no passengers`;
  // No average because all, or most, are still waiting; say how many of each
  const known = count > 0 ? ` · ${count} with a known delay` : "";
  return `${series.label}: no average${known}${stillWaiting}`;
}

// What Recharts hands the hover box, plus the chart's own series list
interface ComparisonTooltipProps {
  // Set by Recharts: true while the pointer is over a bucket
  active?: boolean;
  // One entry per line, all for the same hovered bucket
  payload?: readonly { payload?: ComparisonPoint }[];
  // The chart's series, in legend order, so the lines here match the legend
  series: readonly ChartSeries[];
}

// Hover box with the bucket's time range and both strategies' values
export function ComparisonTooltip({ active, payload, series }: Readonly<ComparisonTooltipProps>) {
  // Both entries carry the same point, so the first is enough even when one line has a gap
  const point = active ? payload?.[0]?.payload : undefined;
  if (!point) return null;
  // <output> is natively a status region, so no ARIA role is needed (Sonar S6819)
  return (
    <output className="comparison-tooltip">
      <strong>{formatElapsedTime(point.time_s)} – {formatElapsedTime(point.end_s)}</strong>
      {series.map((line) => <span key={line.delayKey}>{tooltipLine(point, line)}</span>)}
    </output>
  );
}

interface ComparisonChartProps {
  // One point per 5-minute bucket from `comparisonSeries`; the last one ends at the run end
  points: readonly ComparisonPoint[];
  // Strategy name as the API sends it, e.g. "connection_protection"
  holdingStrategy: string;
}

// Both strategies' average transfer delay per 5-minute bucket, or nothing without buckets
export function ComparisonChart({ points, holdingStrategy }: Readonly<ComparisonChartProps>) {
  const lastPoint = points.at(-1);
  // No points means a run without a positive length, so there is nothing to plot
  if (lastPoint === undefined) return null;
  // The axis ends where the points do, so it cannot disagree with them about the run length
  const duration_s = lastPoint.end_s;
  // One list drives the legend, the lines and the hover box, so they always agree
  const series = comparisonChartSeries(holdingStrategy);

  return (
    <section className="panel comparison-chart" aria-labelledby="comparison-chart-title">
      <div className="comparison-chart-heading">
        <h2 id="comparison-chart-title">Transfer delay: holding vs no holding</h2>
        <ul className="comparison-legend" aria-label="Strategies">
          {series.map((line) => (
            <li key={line.delayKey}>
              {/* The swatch only repeats the line's look; the text is what is read out */}
              <span
                className="comparison-legend-swatch"
                data-line-style={line.lineStyle}
                style={{ borderColor: line.stroke }}
                aria-hidden="true"
              />
              {line.label}
            </li>
          ))}
        </ul>
      </div>
      <div className="comparison-chart-canvas">
        <ResponsiveContainer width="100%" height="100%">
          {/* Recharts types `data` as a mutable array, so pass a copy */}
          <LineChart data={[...points]} margin={{ top: 12, right: 18, bottom: 8, left: 4 }}>
            <CartesianGrid stroke={CHART_GRID_STROKE} strokeDasharray="3 3" />
            {/* A numeric axis places points by time, not by index, so it reaches
                the run end even though the last point sits at its bucket start */}
            <XAxis
              dataKey="time_s"
              type="number"
              domain={[0, duration_s]}
              ticks={timeAxisTicks(0, duration_s, COMPARISON_BUCKET_S)}
              tickFormatter={formatElapsedMinutes}
              allowDecimals={false}
              tick={CHART_AXIS_TICK}
            />
            <YAxis width={58} tickFormatter={(value: number) => `${value}s`} tick={CHART_AXIS_TICK} />
            <Tooltip
              content={<ComparisonTooltip series={series} />}
              cursor={{ stroke: "#16191d", strokeDasharray: "3 3" }}
              // Keep gaps in the hover data, so a bucket left out on both lines still explains why
              filterNull={false}
            />
            {/* Null values break a line instead of being joined. Dots keep a bucket
                with empty buckets on both sides visible, since its line has no length */}
            {series.map((line) => (
              <Line
                key={line.delayKey}
                type="monotone"
                dataKey={line.delayKey}
                name={line.label}
                stroke={line.stroke}
                strokeWidth={2.5}
                strokeDasharray={line.lineStyle === "dashed" ? "6 4" : undefined}
                connectNulls={false}
                dot={{ r: 3, fill: "#fff", stroke: line.stroke, strokeWidth: 2 }}
                isAnimationActive={false}
              />
            ))}
          </LineChart>
        </ResponsiveContainer>
      </div>
      {/* Says what the delay measures, so the chart is not read as the whole cost of holding */}
      <p className="comparison-chart-note">
        Average delay per 5-minute bucket, by when passengers got off the feeder train.
        Transferring passengers only: delay counts from the train they should have caught
        to the one they left on. Passengers still waiting at the end of the run are left out
        of the average, and a point where most are still waiting is not drawn; hover to see how many.
      </p>
    </section>
  );
}
