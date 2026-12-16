// AI contribution: 50% or more AI-generated
/**
 * Compare's chart area (US-6.2, #276): a switch between the pair on screen and
 * the average over several runs, with the button that starts those runs.
 *
 * The runs only start on a click, since they take far longer than one pair.
 */
import type { ReactNode } from "react";

import { PAIRED_REPLICATIONS } from "../lib/paired-comparison";
import { useComparisonStore, type ChartView } from "../store/use-comparison-store";
import { AveragedComparisonChart } from "./averaged-comparison-chart";
import { AveragedDifference } from "./comparison-difference";
import "./averaged-comparison.css";

// Switch buttons, in display order
const VIEWS: readonly { view: ChartView; label: string }[] = [
  { view: "single", label: "This run" },
  { view: "averaged", label: `Average of ${PAIRED_REPLICATIONS} runs` },
];

// The averaged difference and chart, or the panel that starts its runs
function AveragedRuns() {
  const { averaged, settings, startingConditions, runAveraged } = useComparisonStore();
  if (averaged.status === "ready") {
    return (
      <>
        <AveragedDifference comparison={averaged.comparison} />
        <AveragedComparisonChart comparison={averaged.comparison}
          duration_s={startingConditions?.duration_s ?? 0} />
      </>
    );
  }
  const isLoading = averaged.status === "loading";
  // Ten full days go over the API's limit for one request
  const unavailable = settings?.run_length === "full_day"
    ? "Averages are only available for one-hour runs." : null;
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

// `children` is the difference and chart of the pair on screen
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
