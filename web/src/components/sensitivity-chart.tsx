// AI contribution: 50% or more AI-generated
/**
 * Tornado chart of the one-at-a-time sensitivity sweep (US-9.1, Task 9.1.1).
 * Each parameter gets one row, biggest effect at the top. Its two bars start
 * at the default connection rate and end at the rate with the parameter set
 * to its low or high value. The table under the chart gives the exact values
 * and each parameter's confidence badge from US-7.1.
 */
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ReferenceLine,
  ResponsiveContainer,
  XAxis,
  YAxis,
} from "recharts";

import { CHART_AXIS_TICK, CHART_GRID_STROKE } from "../lib/delay-series";
import {
  parameterLabel,
  tornadoRows,
  undefinedResults,
  type SensitivityAnalysis,
  type SensitivityPoint,
} from "../lib/sensitivity";
import { ProvenanceBadge } from "./provenance-badge";
import "./sensitivity-chart.css";

/** Row height in pixels, so three parameters and ten get the same bar size. */
const ROW_HEIGHT_PX = 56;

const formatRate = (point: SensitivityPoint) =>
  point.successful_connection_rate === null
    ? "no affected passengers"
    : `${point.successful_connection_rate.toFixed(1)}%`;

export function SensitivityChart({ data }: Readonly<{ data: SensitivityAnalysis }>) {
  const rows = tornadoRows(data);
  const skipped = undefinedResults(data);
  // Every row shares one baseline run, so the first row's default is everyone's.
  const baseline = rows[0]?.result.default.successful_connection_rate;

  return (
    <section className="panel sensitivity-chart" aria-label="Parameter sensitivity">
      <h2>Which inputs matter most</h2>
      <p>
        Successful connection rate when one input at a time is set to its low
        or high value, with every other setting at its default. The line marks
        the default result.
      </p>
      {rows.length > 0 && baseline != null && (
        <div className="sensitivity-chart-canvas" style={{ height: 70 + rows.length * ROW_HEIGHT_PX }}>
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={rows} layout="vertical" margin={{ top: 8, right: 24, bottom: 8, left: 8 }}>
              <CartesianGrid stroke={CHART_GRID_STROKE} strokeDasharray="3 3" horizontal={false} />
              <XAxis
                type="number"
                domain={[0, 100]}
                tickFormatter={(value: number) => `${value}%`}
                tick={CHART_AXIS_TICK}
              />
              <YAxis type="category" dataKey="label" width={140} tick={CHART_AXIS_TICK} />
              <Legend verticalAlign="top" height={28} />
              <ReferenceLine x={baseline} stroke="#16191d" strokeWidth={2} />
              {/* Fill and the dashed outline both mark the side, so colour is not the only cue. */}
              <Bar dataKey="lowRange" name="Low value" fill="#b9bdb6" stroke="#5b6168"
                strokeDasharray="4 2" isAnimationActive={false} />
              <Bar dataKey="highRange" name="High value" fill="#0b6e69" isAnimationActive={false} />
            </BarChart>
          </ResponsiveContainer>
        </div>
      )}
      <table className="sensitivity-table">
        <thead>
          <tr>
            <th scope="col">Input</th>
            <th scope="col">Low</th>
            <th scope="col">Default</th>
            <th scope="col">High</th>
            <th scope="col">Confidence</th>
          </tr>
        </thead>
        <tbody>
          {[...rows.map((row) => row.result), ...skipped].map((result) => (
            <tr key={result.parameter} data-testid={`sensitivity-${result.parameter}`}>
              <th scope="row">{parameterLabel(result.parameter)} ({result.unit})</th>
              <td>{result.low.parameter_value}: {formatRate(result.low)}</td>
              <td>{result.default.parameter_value}: {formatRate(result.default)}</td>
              <td>{result.high.parameter_value}: {formatRate(result.high)}</td>
              <td>
                <ProvenanceBadge
                  parameterKey={result.parameter}
                  label={parameterLabel(result.parameter)}
                  provenance={result}
                />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {skipped.length > 0 && (
        <p>
          Not in the chart: {skipped.map((result) => parameterLabel(result.parameter)).join(", ")}.
          At least one of its runs had no transferring passengers, so its rate is undefined.
        </p>
      )}
    </section>
  );
}
