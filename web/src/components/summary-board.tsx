// AI contribution: 50% or more AI-generated
/**
 * Summary board at the top of Compare (US-12.1, Task 12.1.1, #383): one
 * headline number (connections gained by holding), then time saved against
 * time lost, the holds used and the conditions both runs shared, so someone
 * can tell in a few seconds whether holding was worth it. Once the averaged
 * runs are in, each number also shows its confidence range, and a button
 * recommends a max hold (#476).
 */
import { formatDuration } from "../lib/comparison-stats";
import { runOperatingRules } from "../lib/run-operating-rules";
import { strategyLabel } from "../lib/run-settings";
import type { StartingConditions } from "../lib/simulation-api";
import { passengerMinutes, type SimulationSummary, type SummaryRange } from "../lib/simulation-summary";
import { useComparisonStore } from "../store/use-comparison-store";
import type { StationViewData } from "../types/station-view";
import { MaxHoldRecommendationPanel } from "./max-hold-recommendation";
import "./summary-board.css";

interface SummaryBoardProps {
  summary: SimulationSummary;
  holding: StationViewData;
  holdingStrategy: string;
  conditions: StartingConditions;
}

/** "+3 connections", "-2 connections" or "No change in connections". */
function headline(gained: number): string {
  if (gained === 0) return "No change in connections";
  const sign = gained > 0 ? "+" : "−";
  return `${sign}${Math.abs(gained)} connection${Math.abs(gained) === 1 ? "" : "s"}`;
}

/** "+3", "−2" or "0", rounded to whole connections. */
function signed(value: number): string {
  const rounded = Math.round(value);
  if (rounded === 0) return "0";
  return `${rounded > 0 ? "+" : "−"}${Math.abs(rounded)}`;
}

/** "range −2 to +5 connections"; nothing below two runs or from an older API. */
function rangeText(range: SummaryRange | undefined, format: (low: number, high: number) => string) {
  if (!range?.confidence_interval) return null;
  return `range ${format(...range.confidence_interval)}`;
}

const connectionRange = (low: number, high: number) => `${signed(low)} to ${signed(high)} connections`;
const minutesRange = (low: number, high: number) =>
  `${Math.round(low / 60).toLocaleString("en-CA")} to ${passengerMinutes(high)}`;

export function SummaryBoard({ summary, holding, holdingStrategy, conditions }: Readonly<SummaryBoardProps>) {
  const { holds } = summary;
  const maxHold = runOperatingRules(holding)?.config.max_hold_time;
  const { averaged } = useComparisonStore();
  const averages = averaged.status === "ready" ? averaged.comparison : null;
  const ranges = averages?.summaryRanges;
  const gainedRange = rangeText(ranges?.connections_gained, connectionRange);
  const savedRange = rangeText(ranges?.time_saved_s, minutesRange);
  const lostRange = rangeText(ranges?.time_lost_s, minutesRange);
  return (
    <section className="panel summary-board" aria-label="Simulation summary">
      <p className="summary-headline">{headline(summary.connections_gained)}</p>
      <p>
        {summary.connections_made_holding} made with holding against{" "}
        {summary.connections_made_no_holding} without
      </p>
      {gainedRange && <p className="summary-range">{gainedRange}</p>}
      <dl className="summary-figures">
        <div>
          <dt>Time saved</dt>
          <dd>{passengerMinutes(summary.time_saved_s)}</dd>
          <dd>by {summary.connected_by_hold} passengers who caught a held train</dd>
          {savedRange && <dd className="summary-range">{savedRange}</dd>}
        </div>
        <div>
          <dt>Time lost</dt>
          <dd>{summary.time_lost_s === null ? "Not recorded" : passengerMinutes(summary.time_lost_s)}</dd>
          <dd>by riders already on the held trains</dd>
          {lostRange && <dd className="summary-range">{lostRange}</dd>}
        </div>
        <div>
          <dt>Holds used</dt>
          {holds.count === 0 || holds.typical_s === null || holds.longest_s === null ? (
            <dd>The strategy never held a train</dd>
          ) : (
            <>
              <dd>{holds.count} hold{holds.count === 1 ? "" : "s"}</dd>
              <dd>typical {formatDuration(holds.typical_s)}, longest {formatDuration(holds.longest_s)}</dd>
            </>
          )}
        </div>
      </dl>
      <p className="summary-conditions">
        {strategyLabel(holdingStrategy)} · {conditions.serviceDate} · seed {conditions.masterSeed}
        {" "}· {formatDuration(conditions.duration_s)} run
        {maxHold === undefined ? "" : ` · holds up to ${formatDuration(maxHold)}`}
      </p>
      {/* The numbers above are this pair's; the ranges come from the averaged runs */}
      <p className="summary-note">
        {averages && ranges
          ? `Ranges are ${Math.round(averages.confidenceLevel * 100)}% confidence ranges from `
            + `${averages.replications} paired runs with different seeds.`
          : "From one paired run with one seed. Run the average below for a confidence range."}
      </p>
      <MaxHoldRecommendationPanel />
    </section>
  );
}
