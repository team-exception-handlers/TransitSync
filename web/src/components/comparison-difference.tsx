// AI contribution: 50% or more AI-generated
/**
 * The difference between holding and no holding, above the chart on each
 * Compare tab (US-6.2, #278): both strategies' average time to depart, the
 * signed gap between them, and how far that number can be trusted.
 *
 * It covers transferring passengers only, so it never says whether holding was
 * worth it overall; the summary board weighs in the riders already on board.
 */
import { useId, type ReactNode } from "react";

import { differenceConclusion } from "../lib/difference-summary";
import type { PairedComparison } from "../lib/paired-comparison";
import type { PassengerSplit } from "../lib/simulation-api";
import { comparedPassengers, type TimeToDepartMeans } from "../lib/time-to-depart";
import { comparisonChartSeries } from "./comparison-chart-series";
import "./comparison-difference.css";

// "+6.0 s", "−5.3 s" or "0.0 s"; the sign follows the rounded value, so never "−0.0 s"
function signedSeconds(value_s: number): string {
  const size = Math.abs(value_s).toFixed(1);
  if (Number(size) === 0) return `${size} s`;
  return `${value_s < 0 ? "−" : "+"}${size} s`;
}

interface DifferencePanelProps {
  // Strategy that ran, as the API names it
  holdingStrategy: string;
  // What the numbers show; left out when they cannot support a conclusion
  conclusion?: string;
  // Null when there was nobody to compare
  values: { holding_mean_s: number; no_holding_mean_s: number; difference_s: number } | null;
  // Confidence range of the difference, with its name; only averaged runs have one
  range?: { label: string; text: string };
  // Where the numbers come from, after the sentence saying what they measure
  children: ReactNode;
}

// What both tabs share: heading, the three numbers and the note
function DifferencePanel({
  holdingStrategy, conclusion, values, range, children,
}: Readonly<DifferencePanelProps>) {
  const titleId = useId();
  // Named as in the chart's legend
  const [noHolding, holding] = comparisonChartSeries(holdingStrategy);
  return (
    <section className="panel comparison-difference" aria-labelledby={titleId}>
      <h2 id={titleId}>Difference in time to depart</h2>
      {conclusion && <p className="comparison-difference-conclusion">{conclusion}</p>}
      {values !== null && (
        <dl className="comparison-stats-values">
          <div><dt>{noHolding.label}</dt><dd>{values.no_holding_mean_s.toFixed(1)} s</dd></div>
          <div><dt>{holding.label}</dt><dd>{values.holding_mean_s.toFixed(1)} s</dd></div>
          <div><dt>Holding minus no holding</dt><dd>{signedSeconds(values.difference_s)}</dd></div>
          {range && <div><dt>{range.label}</dt><dd>{range.text}</dd></div>}
        </dl>
      )}
      <p className="comparison-note">
        Average time from getting off the feeder train to leaving on the connecting one, for
        transferring passengers only. {children}
      </p>
    </section>
  );
}

interface RunDifferenceProps {
  holdingStrategy: string;
  // The API's averages for this pair; null when it compared nobody
  means: TimeToDepartMeans | null;
  // Gives how many passengers the averages cover
  split: PassengerSplit;
}

// "This run": one seed, so the numbers come without a conclusion
export function RunDifference({ holdingStrategy, means, split }: Readonly<RunDifferenceProps>) {
  if (means === null) {
    return (
      <DifferencePanel holdingStrategy={holdingStrategy} conclusion={differenceConclusion(null)} values={null}>
        Nobody was in both runs and left in at least one of them.
      </DifferencePanel>
    );
  }
  const values = { ...means, difference_s: means.holding_mean_s - means.no_holding_mean_s };
  return (
    <DifferencePanel holdingStrategy={holdingStrategy} values={values}>
      One run only, so it may be luck. Passengers compared: {comparedPassengers(split)}. Left out
      (missing from a run, or still waiting at the end of both): {split.not_compared}. The chart
      below shows transfer delay, which does not count time on a held train.
    </DifferencePanel>
  );
}

// "Average of 10 runs": says faster or slower only when the confidence range allows it
export function AveragedDifference({ comparison }: Readonly<{ comparison: PairedComparison }>) {
  const { difference, holdingStrategy, replications } = comparison;
  const range_s = difference?.range_s;
  const range = range_s ? {
    // 0.95 reads as 95%
    label: `${Math.round(comparison.confidenceLevel * 100)}% confidence range`,
    text: `${signedSeconds(range_s[0])} to ${signedSeconds(range_s[1])}`,
  } : undefined;
  return (
    <DifferencePanel holdingStrategy={holdingStrategy} conclusion={differenceConclusion(difference)}
      values={difference} range={range}>
      From {difference?.runs_used ?? 0} of {replications} runs.
    </DifferencePanel>
  );
}
