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
import type { PassengerOutcome } from "../types/stationView";

// Bucket width in seconds, the same 5 minutes as the delay chart (US-6.4).
export const COMPARISON_BUCKET_S = 300;

// One bucket of both series; a null average means nobody in that bucket.
export interface ComparisonPoint {
  time_s: number;
  end_s: number;
  holding_delay_s: number | null;
  holding_count: number;
  no_holding_delay_s: number | null;
  no_holding_count: number;
}

// Running delay total (seconds) and passenger count for each bucket.
interface BucketTotals {
  totals: number[];
  counts: number[];
}

/**
 * Add each passenger with a known delay to the bucket they alighted in. Those
 * still waiting at run end are skipped; the run end joins the last bucket.
 */
function bucketTotals(
  outcomes: readonly PassengerOutcome[],
  duration_s: number,
  bucketCount: number,
): BucketTotals {
  const totals = new Array<number>(bucketCount).fill(0);
  const counts = new Array<number>(bucketCount).fill(0);
  for (const { alighting_s, delay_s } of outcomes) {
    if (delay_s === null || alighting_s < 0 || alighting_s > duration_s) continue;
    const bucket = Math.min(Math.floor(alighting_s / COMPARISON_BUCKET_S), bucketCount - 1);
    totals[bucket] += delay_s;
    counts[bucket] += 1;
  }
  return { totals, counts };
}

// Mean delay of one bucket, or null so the chart leaves a gap.
function average(totals: BucketTotals, bucket: number): number | null {
  const count = totals.counts[bucket];
  return count === 0 ? null : totals.totals[bucket] / count;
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
    no_holding_delay_s: average(base, bucket),
    no_holding_count: base.counts[bucket],
  }));
}
