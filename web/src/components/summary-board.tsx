// AI contribution: 50% or more AI-generated
/**
 * Summary board at the top of Compare (US-12.1, Task 12.1.1, #383): one
 * headline number (connections gained by holding), then time saved against
 * time lost, the holds used and the conditions both runs shared, so someone
 * can tell in a few seconds whether holding was worth it.
 */
import { formatDuration } from "../lib/comparison-stats";
import { runOperatingRules } from "../lib/run-operating-rules";
import { strategyLabel } from "../lib/run-settings";
import type { StartingConditions } from "../lib/simulation-api";
import { passengerMinutes, type SimulationSummary } from "../lib/simulation-summary";
import type { StationViewData } from "../types/station-view";
import { IllustrativeLimitsNotice } from "./illustrative-limits-notice";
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

export function SummaryBoard({ summary, holding, holdingStrategy, conditions }: Readonly<SummaryBoardProps>) {
  const { holds } = summary;
  const maxHold = runOperatingRules(holding)?.config.max_hold_time;
  return (
    <section className="panel summary-board" aria-label="Simulation summary">
      <p className="summary-headline">{headline(summary.connections_gained)}</p>
      <p>
        {summary.connections_made_holding} made with holding against{" "}
        {summary.connections_made_no_holding} without
      </p>
      <dl className="summary-figures">
        <div>
          <dt>Time saved</dt>
          <dd>{passengerMinutes(summary.time_saved_s)}</dd>
          <dd>by {summary.connected_by_hold} passengers who caught a held train</dd>
        </div>
        <div>
          <dt>Time lost</dt>
          <dd>{summary.time_lost_s === null ? "Not recorded" : passengerMinutes(summary.time_lost_s)}</dd>
          <dd>by riders already on the held trains</dd>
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
      {/* US-6.2 replications give a range; this pair is one seed, so it has none. */}
      <p className="summary-note">
        From one paired run with one seed, so there is no confidence range yet.
      </p>
      <IllustrativeLimitsNotice />
    </section>
  );
}
