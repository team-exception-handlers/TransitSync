// AI contribution: 50% or more AI-generated
// The two lines of both holding vs no-holding charts (US-6.2, #275, #276), shared by their
// legends, lines and hover boxes. Kept out of the component file, which may only export components
import { strategyLabel } from "../lib/run-settings";

// How one strategy's line is drawn and which point fields it reads
interface SeriesStyle {
  // Point field with this side's average delay in seconds, null for an empty bucket
  delayKey: "holding_delay_s" | "no_holding_delay_s";
  countKey: "holding_count" | "no_holding_count";
  // Point field with how many were still waiting at run end, left out of the average
  waitingKey: "holding_waiting" | "no_holding_waiting";
  // Fields of the averaged chart's points: the average over several runs and its range
  meanKey: "holding_mean_s" | "no_holding_mean_s";
  rangeKey: "holding_range_s" | "no_holding_range_s";
  // How many the average counts as leaving at the run end
  cappedKey: "holding_capped" | "no_holding_capped";
  stroke: string;
  // Band colour; holding's is brighter than its line, which turns greyish once see-through
  bandFill: string;
  // Applied to the line and its swatch alike, so the legend always matches
  lineStyle: "solid" | "dashed";
}

// No holding first, as in the Compare panels. Dashes tell the lines apart without colour;
// blue keeps holding apart from the delay chart's red hold markers (US-6.4)
const NO_HOLDING: SeriesStyle = {
  delayKey: "no_holding_delay_s", countKey: "no_holding_count", waitingKey: "no_holding_waiting",
  meanKey: "no_holding_mean_s", rangeKey: "no_holding_range_s", cappedKey: "no_holding_capped",
  stroke: "#6b7280", bandFill: "#6b7280", lineStyle: "dashed",
};
const HOLDING: SeriesStyle = {
  delayKey: "holding_delay_s", countKey: "holding_count", waitingKey: "holding_waiting",
  meanKey: "holding_mean_s", rangeKey: "holding_range_s", cappedKey: "holding_capped",
  stroke: "#1d4ed8", bandFill: "#0066ff", lineStyle: "solid",
};

export interface ChartSeries extends SeriesStyle {
  label: string;
}

// Both series in legend order; the holding one is named after the strategy that ran
export function comparisonChartSeries(holdingStrategy: string): ChartSeries[] {
  return [
    { ...NO_HOLDING, label: "No holding" },
    { ...HOLDING, label: `Holding (${strategyLabel(holdingStrategy)})` },
  ];
}
