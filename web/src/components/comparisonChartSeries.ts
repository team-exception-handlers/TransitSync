// AI contribution: 50% or more AI-generated
// The two lines of the holding vs no-holding chart (US-6.2, #275), shared by its legend,
// lines and hover box. Kept out of the component file, which may only export components
import { strategyLabel } from "../lib/run-settings";

// How one strategy's line is drawn and which point fields it reads
interface SeriesStyle {
  // Point field with this side's average delay in seconds, null for an empty bucket
  delayKey: "holding_delay_s" | "no_holding_delay_s";
  countKey: "holding_count" | "no_holding_count";
  // Point field with how many were still waiting at run end, left out of the average
  waitingKey: "holding_waiting" | "no_holding_waiting";
  stroke: string;
  // Applied to the line and its swatch alike, so the legend always matches
  lineStyle: "solid" | "dashed";
}

// No holding first, as in the Compare panels. Dashes tell the lines apart without colour;
// blue keeps holding apart from the delay chart's red hold markers (US-6.4)
const NO_HOLDING: SeriesStyle = {
  delayKey: "no_holding_delay_s", countKey: "no_holding_count", waitingKey: "no_holding_waiting",
  stroke: "#6b7280", lineStyle: "dashed",
};
const HOLDING: SeriesStyle = {
  delayKey: "holding_delay_s", countKey: "holding_count", waitingKey: "holding_waiting",
  stroke: "#1d4ed8", lineStyle: "solid",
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
