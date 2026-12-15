// AI contribution: 50% or more AI-generated
/**
 * Holding versus no-holding delay over time for the comparison chart (US-6.2, #275).
 *
 * An Adapter from both runs' passenger outcomes to chart points. Each point is
 * one 5-minute bucket with both strategies' averages, so the lines share one
 * time axis. Delay is `PassengerOutcome.delay_s` (first missed departure to
 * actual departure, 0 if made), so a miss counts its full cost; platform-wait
 * buckets stop at the miss and would favour no holding. Transfers only.
 */
import type { PassengerOutcome } from "../types/station-view";

// Bucket width in seconds, the same 5 minutes as the delay chart (US-6.4).
export const COMPARISON_BUCKET_S = 300;

// One bucket of both series; a null average means nobody with a known delay, or
// most still waiting. `*_waiting` counts those still waiting at run end
export interface ComparisonPoint {
  time_s: number;
  end_s: number;
  holding_delay_s: number | null;
  holding_count: number;
  holding_waiting: number;
  no_holding_delay_s: number | null;
  no_holding_count: number;
  no_holding_waiting: number;
}

// Running delay total (seconds), passenger count and still-waiting count per bucket.
interface BucketTotals {
  totals: number[];
  counts: number[];
  waiting: number[];
}

/**
 * Add each passenger to the bucket they alighted in; the run end joins the last
 * bucket. Those still waiting at run end have no delay yet (often the worst
 * ones, who missed a train), so they are counted apart instead of averaged.
 */
function bucketTotals(
  outcomes: readonly PassengerOutcome[],
  duration_s: number,
  bucketCount: number,
): BucketTotals {
  const totals = new Array<number>(bucketCount).fill(0);
  const counts = new Array<number>(bucketCount).fill(0);
  const waiting = new Array<number>(bucketCount).fill(0);
  for (const { alighting_s, delay_s } of outcomes) {
    if (alighting_s < 0 || alighting_s > duration_s) continue;
    const bucket = Math.min(Math.floor(alighting_s / COMPARISON_BUCKET_S), bucketCount - 1);
    if (delay_s === null) {
      waiting[bucket] += 1;
      continue;
    }
    totals[bucket] += delay_s;
    counts[bucket] += 1;
  }
  return { totals, counts, waiting };
}

// Mean delay of one bucket, or null for a gap: nobody in it, or more than half still
// waiting, whose known few mostly made it and would look far too good (#447 review)
function average(totals: BucketTotals, bucket: number): number | null {
  const count = totals.counts[bucket];
  if (count === 0 || totals.waiting[bucket] > count) return null;
  return totals.totals[bucket] / count;
}

/**
 * One point per bucket over `[0, duration_s]` seconds, the last one possibly
 * shorter. A length that is not positive, or NaN (arrays would throw), gives none.
 */
export function comparisonSeries(
  holding: readonly PassengerOutcome[],
  noHolding: readonly PassengerOutcome[],
  duration_s: number,
): ComparisonPoint[] {
  if (!(duration_s > 0)) return [];
  const bucketCount = Math.ceil(duration_s / COMPARISON_BUCKET_S);
  const held = bucketTotals(holding, duration_s, bucketCount);
  const base = bucketTotals(noHolding, duration_s, bucketCount);
  return Array.from({ length: bucketCount }, (_, bucket) => ({
    time_s: bucket * COMPARISON_BUCKET_S,
    end_s: Math.min((bucket + 1) * COMPARISON_BUCKET_S, duration_s),
    holding_delay_s: average(held, bucket),
    holding_count: held.counts[bucket],
    holding_waiting: held.waiting[bucket],
    no_holding_delay_s: average(base, bucket),
    no_holding_count: base.counts[bucket],
    no_holding_waiting: base.waiting[bucket],
  }));
}

// True when the chart draws both lines on top of each other; false with nothing drawn
export function linesMatch(points: readonly ComparisonPoint[]): boolean {
  return points.some((point) => point.holding_delay_s !== null)
    && points.every((point) => point.holding_delay_s === point.no_holding_delay_s);
}
