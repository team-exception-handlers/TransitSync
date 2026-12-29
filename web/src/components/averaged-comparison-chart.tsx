// AI contribution: 50% or more AI-generated
/**
 * Time to depart with and without holding, averaged over several runs, with
 * each strategy's confidence range shaded behind its line (US-6.2, #276). Buckets
 * where the run ended before many of the passengers left are striped (#545).
 *
 * A separate chart from `ComparisonChart` because it plots another metric. Both
 * share the series colours, legend, axis look and styles.
 */
import {
  Area,
  CartesianGrid,
  ComposedChart,
  Line,
  ReferenceArea,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

// Same buckets, time formats and axis colours as the single-run chart
import { COMPARISON_BUCKET_S } from "../lib/comparison-series";
import {
  CHART_AXIS_TICK,
  CHART_GRID_STROKE,
  formatElapsedMinutes,
  formatElapsedTime,
  timeAxisTicks,
} from "../lib/delay-series";
import {
  averagedSeries,
  CUT_SHORT_PERCENT,
  cutShortCount,
  holdingChangedNothing,
  isCutShort,
  type AveragedPoint,
  type PairedComparison,
} from "../lib/paired-comparison";
import { type ChartSeries, comparisonChartSeries } from "./comparison-chart-series";
import { ComparisonLegend } from "./comparison-legend";
import "./comparison-chart.css";

// Light enough to read the lines and the other band through
const BAND_OPACITY = 0.28;

// Stripes for buckets the run end cut short: 3.39:1 on white (WCAG asks 3:1), where a
// flat grey light enough to see the bands through is 1.15:1. The legend swatch uses these too
const CUT_SHORT_STRIPE = "#878c93";
const CUT_SHORT_STRIPE_WIDTH = 1.5;
const CUT_SHORT_STRIPE_GAP = 6;
// Only one averaged chart is ever shown, so this ID is unique
const CUT_SHORT_PATTERN_ID = "cut-short-stripes";
// -45deg here slants like the pattern's rotate(45)
const CUT_SHORT_SWATCH = {
  background: "repeating-linear-gradient(-45deg, "
    + `${CUT_SHORT_STRIPE} 0 ${CUT_SHORT_STRIPE_WIDTH}px, `
    + `transparent ${CUT_SHORT_STRIPE_WIDTH}px ${CUT_SHORT_STRIPE_GAP}px)`,
};

// One tooltip line: the strategy's average and its range, or why there is none
function tooltipLine(point: AveragedPoint, series: ChartSeries): string {
  const mean_s = point[series.meanKey];
  const range_s = point[series.rangeKey];
  if (mean_s === null) {
    return `${series.label}: ${point.left_out > 0 ? "no average" : "no passengers"}`;
  }
  const average = `${series.label}: ${mean_s.toFixed(1)} s`;
  if (range_s === null) return `${average} · too few runs for a range`;
  return `${average} (${range_s[0].toFixed(1)} to ${range_s[1].toFixed(1)} s)`;
}

// Tooltip lines counting the passengers cut short, if any, even too few for stripes.
// "Had not left" covers walking, on the platform and on a train that has not left yet
function cutShortLines(point: AveragedPoint, series: readonly ChartSeries[], replications: number): string[] {
  if (cutShortCount(point) === 0) return [];
  const lines = [`Had not left by the run end, of ${point.passengers} passengers over ${replications} runs:`];
  for (const { label, cappedKey } of series) {
    if (point[cappedKey] > 0) lines.push(`${label}: ${point[cappedKey]} counted as leaving at the run end`);
  }
  if (point.left_out > 0) lines.push(`With either strategy: ${point.left_out} not in the averages`);
  return lines;
}

// What Recharts hands the hover box, plus the chart's own series list
interface AveragedTooltipProps {
  // Both set by Recharts; every entry carries the same hovered point
  active?: boolean;
  payload?: readonly { payload?: AveragedPoint }[];
  // In legend order, so the hover lines match the legend
  series: readonly ChartSeries[];
  replications: number;
}

// Hover box with the bucket's time range and both strategies' values
function AveragedTooltip({ active, payload, series, replications }: Readonly<AveragedTooltipProps>) {
  const point = active ? payload?.[0]?.payload : undefined;
  if (!point) return null;
  // Some runs can have nobody in this bucket; say so, as the legend gives the full count
  const partial = point.runs_used > 0 && point.runs_used < replications;
  // <output> is natively a status region, so no ARIA role is needed (Sonar S6819)
  return (
    <output className="comparison-tooltip">
      <strong>
        {formatElapsedTime(point.time_s)} – {formatElapsedTime(point.end_s)}
        {partial && ` · ${point.runs_used} of ${replications} runs`}
      </strong>
      {series.map((line) => <span key={line.meanKey}>{tooltipLine(point, line)}</span>)}
      {cutShortLines(point, series, replications).map((text) => <span key={text}>{text}</span>)}
    </output>
  );
}

// Ranges with none on either side. A band there has no width, so it needs a bar instead
function isolatedRanges(points: readonly AveragedPoint[], rangeKey: ChartSeries["rangeKey"]) {
  return points.flatMap((point, index) => {
    const range_s = point[rangeKey];
    const neighbour = points[index - 1]?.[rangeKey] ?? points[index + 1]?.[rangeKey];
    return range_s && !neighbour ? [{ time_s: point.time_s, range_s }] : [];
  });
}

interface AveragedComparisonChartProps {
  // The checked API response, from `runPairedComparison`
  comparison: PairedComparison;
  // Length of one run in seconds, where the time axis ends
  duration_s: number;
}

// Both strategies' averages and ranges per 5-minute bucket, or nothing without a run length
export function AveragedComparisonChart({ comparison, duration_s }: Readonly<AveragedComparisonChartProps>) {
  const points = averagedSeries(comparison, duration_s);
  if (points.length === 0) return null;
  // One list drives the legend, bands, lines and hover box, so they always agree
  const series = comparisonChartSeries(comparison.holdingStrategy);
  const { replications } = comparison;
  const cutShort = points.filter(isCutShort);
  // 0.95 reads as 95%
  const level = Math.round(comparison.confidenceLevel * 100);

  return (
    <section className="panel comparison-chart" aria-labelledby="averaged-chart-title">
      <div className="comparison-chart-heading">
        <h2 id="averaged-chart-title">Time to depart: holding vs no holding</h2>
        <ComparisonLegend series={series}>
          <li>
            <span className="comparison-legend-band" aria-hidden="true" />
            Shaded: {level}% confidence range, {replications} runs
          </li>
          {cutShort.length > 0 && (
            <li>
              <span className="comparison-legend-cut-short" style={CUT_SHORT_SWATCH} aria-hidden="true" />
              {"Cut short by the run end"}
            </li>
          )}
        </ComparisonLegend>
      </div>
      {/* The two lines then cover each other, which looks like one is missing */}
      {holdingChangedNothing(comparison) && (
        <p className="comparison-chart-note">
          Holding did not change transfer times in any of these {replications} runs.
        </p>
      )}
      <div className="comparison-chart-canvas">
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart data={points} margin={{ top: 12, right: 18, bottom: 8, left: 4 }}>
            <CartesianGrid stroke={CHART_GRID_STROKE} strokeDasharray="3 3" />
            {/* A numeric axis places points by time and reaches the run end, which is
                after the last bucket starts */}
            <XAxis
              dataKey="time_s"
              type="number"
              domain={[0, duration_s]}
              ticks={timeAxisTicks(0, duration_s, COMPARISON_BUCKET_S)}
              tickFormatter={formatElapsedMinutes}
              allowDecimals={false}
              tick={CHART_AXIS_TICK}
            />
            {/* Fitted to the data: from 0, a range of a few seconds would be too thin to see */}
            <YAxis
              width={58}
              domain={["auto", "auto"]}
              tickFormatter={(value: number) => `${value}s`}
              tick={CHART_AXIS_TICK}
            />
            <Tooltip
              content={<AveragedTooltip series={series} replications={replications} />}
              cursor={{ stroke: "#16191d", strokeDasharray: "3 3" }}
              // Keep gaps hoverable, so an empty bucket can say why
              filterNull={false}
            />
            <defs>
              <pattern
                id={CUT_SHORT_PATTERN_ID}
                width={CUT_SHORT_STRIPE_GAP}
                height={CUT_SHORT_STRIPE_GAP}
                patternUnits="userSpaceOnUse"
                patternTransform="rotate(45)"
              >
                <line y2={CUT_SHORT_STRIPE_GAP} stroke={CUT_SHORT_STRIPE} strokeWidth={CUT_SHORT_STRIPE_WIDTH} />
              </pattern>
            </defs>
            {/* Before the bands, which share their layer. Recharts fades these to 0.5 by default */}
            {cutShort.map(({ time_s, end_s }) => (
              <ReferenceArea
                key={time_s}
                x1={time_s}
                x2={end_s}
                fill={`url(#${CUT_SHORT_PATTERN_ID})`}
                fillOpacity={1}
              />
            ))}
            {/* Recharts draws areas under lines. Both use straight segments: smoothing each
                apart could bend a line out of its own band */}
            {series.map((line) => (
              <Area
                key={line.rangeKey}
                dataKey={line.rangeKey}
                type="linear"
                stroke="none"
                fill={line.bandFill}
                fillOpacity={BAND_OPACITY}
                activeDot={false}
                isAnimationActive={false}
              />
            ))}
            {/* These share the lines' layer, so they must come before them */}
            {series.map((line) => isolatedRanges(points, line.rangeKey).map(({ time_s, range_s }) => (
              <ReferenceLine
                key={`${line.rangeKey}-${time_s}`}
                segment={[{ x: time_s, y: range_s[0] }, { x: time_s, y: range_s[1] }]}
                stroke={line.bandFill}
                strokeWidth={8}
                strokeOpacity={BAND_OPACITY}
              />
            )))}
            {/* A bucket with no passengers breaks the line. Dots keep one visible when
                both its neighbours are empty */}
            {series.map((line) => (
              <Line
                key={line.meanKey}
                type="linear"
                dataKey={line.meanKey}
                stroke={line.stroke}
                strokeWidth={2.5}
                strokeDasharray={line.lineStyle === "dashed" ? "6 4" : undefined}
                connectNulls={false}
                dot={{ r: 3, fill: "#fff", stroke: line.stroke, strokeWidth: 2 }}
                isAnimationActive={false}
              />
            ))}
          </ComposedChart>
        </ResponsiveContainer>
      </div>
      {/* Says what is measured and how far the bands can be trusted */}
      <p className="comparison-chart-note">
        Average time from getting off the feeder train to leaving on the connecting train,
        over {replications} runs with different random seeds. Transferring passengers only,
        by when they got off. The vertical axis may not start at 0. Overlapping bands do not
        mean holding made no difference.
      </p>
      {cutShort.length > 0 && (
        <p className="comparison-chart-note">
          Where the chart is striped, at least {CUT_SHORT_PERCENT}% of the passengers had not
          left by the run end with one or both strategies, so a drop there may not be real.
          Hover over any part of the chart to see how many.
        </p>
      )}
    </section>
  );
}
