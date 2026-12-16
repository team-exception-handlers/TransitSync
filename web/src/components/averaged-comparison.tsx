// AI contribution: 50% or more AI-generated
/**
 * Compare's chart area (US-6.2, #276): a switch between the pair on screen and
 * the average over several runs, with the button that starts those runs.
 *
 * The runs only start on a click, since they take far longer than one pair.
 */
import type { ReactNode } from "react";

import { PAIRED_REPLICATIONS } from "../lib/paired-comparison";
import { strategyLabel } from "../lib/run-settings";
import { useComparisonStore, type ChartView } from "../store/use-comparison-store";
import type { RunSettings } from "../types/run-settings";
import { AveragedComparisonChart } from "./averaged-comparison-chart";
import "./averaged-comparison.css";

// Switch buttons, in display order
const VIEWS: readonly { view: ChartView; label: string }[] = [
  { view: "single", label: "This run" },
  { view: "averaged", label: `Average of ${PAIRED_REPLICATIONS} runs` },
];

// Why these settings cannot be averaged, or null. Both go over the API's limits for one request
function unavailableReason(settings: RunSettings | null): string | null {
  if (settings?.run_length === "full_day") return "Averages are only available for one-hour runs.";
  if (settings?.strategy === "rolling_horizon") {
    return `Averages are not available for ${strategyLabel(settings.strategy)}, which takes too long to repeat.`;
  }
  return null;
}

// The averaged chart, or the panel that starts its runs
function AveragedRuns() {
  const { averaged, settings, startingConditions, runAveraged } = useComparisonStore();
  if (averaged.status === "ready") {
    return <AveragedComparisonChart comparison={averaged.comparison}
      duration_s={startingConditions?.duration_s ?? 0} />;
  }
  const isLoading = averaged.status === "loading";
  const unavailable = unavailableReason(settings);
  return (
    <section className="panel averaged-comparison-start" aria-label="Averaged runs">
      <p>
        One run can be lucky or unlucky. This repeats both strategies with{" "}
        {PAIRED_REPLICATIONS} different random seeds and shows the average, with a range for
        how sure it is. It can take a minute or more.
      </p>
      <button type="button" className="playback-button primary" disabled={isLoading || unavailable !== null}
        onClick={() => void runAveraged()}>
        {averaged.status === "error" ? "Try again" : `Run ${PAIRED_REPLICATIONS} times`}
      </button>
      {/* Always present, so a screen reader announces the change */}
      <output className="averaged-comparison-status">
        {isLoading ? `Running both strategies ${PAIRED_REPLICATIONS} times…` : unavailable}
      </output>
      {averaged.status === "error" && <p className="comparison-error" role="alert">{averaged.error}</p>}
    </section>
  );
}

// `children` is the chart of the pair on screen
export function AveragedComparison({ children }: Readonly<{ children: ReactNode }>) {
  const { chartView, showChart } = useComparisonStore();
  return (
    <div className="averaged-comparison">
      {/* A <fieldset> is a native group, so no ARIA role is needed */}
      <fieldset className="segmented-control averaged-comparison-switch" aria-label="Chart data">
        {VIEWS.map(({ view, label }) => (
          <button key={view} type="button" aria-pressed={view === chartView}
            onClick={() => showChart(view)}>
            {label}
          </button>
        ))}
      </fieldset>
      {chartView === "single" ? children : <AveragedRuns />}
    </div>
  );
}
