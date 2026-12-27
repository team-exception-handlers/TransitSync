// AI contribution: 50% or more AI-generated
/**
 * Holding versus no holding averaged over several random seeds (US-6.2, #276).
 *
 * An Adapter from `/simulation/paired-comparison` to chart points: each
 * strategy's mean time to depart per 5-minute bucket, with its confidence range
 * and how many passengers the run end cut short (#545).
 * Time to depart runs from leaving the feeder train to leaving on the connecting
 * one, so it is not the delay that `comparison-series.ts` plots.
 * It also reads the paired difference between the strategies (#278) and the
 * summary board's ranges (#476).
 */
import type { RunSettings } from "../types/run-settings";
import { COMPARISON_BUCKET_S } from "./comparison-series";
import { requestRun, type RunSimulationOptions } from "./simulation-api";
import { parseSummaryRanges, type SummaryRanges } from "./simulation-summary";

// Pairs of runs per request; ten one-hour pairs fit the API's time limit
export const PAIRED_REPLICATIONS = 10;

// Seconds by which a difference and its two means may disagree
const ROUNDING_S = 1e-6;

// The chart marks a bucket from this share of its passengers cut short (#545). In
// one-hour runs at all three connections, buckets had at most 1.6% or at least 7%
export const CUT_SHORT_PERCENT = 5;

// Lower and upper end, in seconds
export type ConfidenceRange = readonly [number, number];

// One strategy's result for passengers who got off in one 5-minute bucket
export interface StrategyBucket {
  // Seconds from run start
  start_s: number;
  // Runs where a passenger here left; the others are left out of the mean
  runs_used: number;
  // Null when nobody here left before the run end
  mean_s: number | null;
  // Null when fewer than two runs have a mean here
  range_s: ConfidenceRange | null;
  // Passengers over all runs who had not left by the run end (#545). Capped ones
  // left with the other strategy only, so the mean counts them as leaving then
  capped: number;
  // Left with neither strategy, so in no mean; the same for both strategies
  left_out: number;
  // Everyone here over all runs, whether or not they left
  passengers: number;
}

// Both strategies over the whole run, and D_bar from Mathematical Foundations
// section 10: the average over the runs of holding minus no holding
export interface PairedDifference {
  holding_mean_s: number;
  no_holding_mean_s: number;
  // Below 0 means less time with holding
  difference_s: number;
  // Null when fewer than two runs had a passenger
  range_s: ConfidenceRange | null;
  // Runs with at least one compared passenger
  runs_used: number;
}

// The checked response; both strategies have the same buckets
export interface PairedComparison {
  holdingStrategy: string;
  replications: number;
  // A fraction, for example 0.95
  confidenceLevel: number;
  holding: readonly StrategyBucket[];
  noHolding: readonly StrategyBucket[];
  // Null when no run had a passenger to compare
  difference: PairedDifference | null;
  // The summary board's ranges over the same runs (#476); absent from an older API
  summaryRanges?: SummaryRanges;
}

// One bucket of both strategies; nulls leave a gap in the line or band
export interface AveragedPoint {
  time_s: number;
  end_s: number;
  // The same for both strategies, 0 in a gap
  runs_used: number;
  holding_mean_s: number | null;
  holding_range_s: ConfidenceRange | null;
  no_holding_mean_s: number | null;
  no_holding_range_s: ConfidenceRange | null;
  // The counts of `StrategyBucket`, 0 in a gap
  holding_capped: number;
  no_holding_capped: number;
  left_out: number;
  passengers: number;
}

type Fields = Record<string, unknown>;

// An object's fields, or none for anything else
const fieldsOf = (value: unknown): Fields =>
  (typeof value === "object" && value !== null ? value : {}) as Fields;

const isFiniteNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

// A whole number, 0 or more
const isCount = (value: unknown): value is number =>
  isFiniteNumber(value) && Number.isInteger(value) && value >= 0;

// A whole number of runs, at least one
const isRunCount = (value: unknown): value is number => isCount(value) && value >= 1;

// Null, or two ends with the mean between them; equal ends are a real range
function isRangeOrNull(value: unknown, mean_s: number): value is ConfidenceRange | null {
  if (value === null) return true;
  return Array.isArray(value) && value.length === 2 && value.every(isFiniteNumber)
    && value[0] <= mean_s && mean_s <= value[1];
}

// A start off the 5-minute grid would match no chart point and vanish
function parseBucket(value: unknown, side: string): StrategyBucket {
  const {
    start_s, replications_used: runs_used, mean_s, confidence_interval_s: range_s,
    capped_passengers: capped, left_out_passengers: left_out, passengers,
  } = fieldsOf(value);
  const startsOnGrid = isFiniteNumber(start_s) && start_s >= 0 && start_s % COMPARISON_BUCKET_S === 0;
  if (startsOnGrid && isCount(capped) && isCount(left_out) && isCount(passengers)) {
    // Nobody left in any run: no mean, and everyone here is left out
    if (runs_used === 0 && mean_s === null && range_s === null && capped === 0
      && left_out > 0 && left_out === passengers) {
      return { start_s, runs_used, mean_s: null, range_s: null, capped, left_out, passengers };
    }
    // A mean needs someone who left, so not everyone can be left out
    if (isRunCount(runs_used) && isFiniteNumber(mean_s) && isRangeOrNull(range_s, mean_s)
      && left_out < passengers && capped + left_out <= passengers) {
      return { start_s, runs_used, mean_s, range_s, capped, left_out, passengers };
    }
  }
  throw new TypeError(`Invalid ${side} bucket`);
}

// What two strategies' buckets share when they cover the same passengers. Nobody is
// capped with both, so all the counts together fit in the bucket
const coversSamePassengers = (bucket: StrategyBucket, other: StrategyBucket) =>
  bucket.start_s === other.start_s && bucket.runs_used === other.runs_used
  && bucket.left_out === other.left_out && bucket.passengers === other.passengers
  && bucket.left_out + bucket.capped + other.capped <= bucket.passengers;

// One strategy's buckets, in time order and without repeats
function parseBuckets(value: unknown, side: string): StrategyBucket[] {
  const { buckets } = fieldsOf(value);
  if (!Array.isArray(buckets)) throw new TypeError(`Invalid ${side} buckets`);
  const parsed = buckets.map((bucket) => parseBucket(bucket, side));
  if (parsed.some((bucket, index) => index > 0 && bucket.start_s <= parsed[index - 1].start_s)) {
    throw new TypeError(`Invalid ${side} bucket order`);
  }
  return parsed;
}

// The overall difference. The API sends all three numbers or, with nobody to compare, none
function parseDifference(body: Fields): PairedDifference | null {
  const {
    mean_difference_s: difference_s, confidence_interval_s: range_s, replications_used: runs_used,
  } = fieldsOf(body.statistics);
  const { mean_s: holding_mean_s } = fieldsOf(body.holding);
  const { mean_s: no_holding_mean_s } = fieldsOf(body.no_holding);
  if (runs_used === 0 && [difference_s, range_s, holding_mean_s, no_holding_mean_s]
    .every((value) => value === null)) return null;
  if (!isRunCount(runs_used) || !isFiniteNumber(holding_mean_s) || !isFiniteNumber(no_holding_mean_s)
    || !isFiniteNumber(difference_s) || !isRangeOrNull(range_s, difference_s)
    // A flipped sign would turn "faster" into "slower". The two can differ by rounding
    || Math.abs(holding_mean_s - no_holding_mean_s - difference_s) > ROUNDING_S) {
    throw new TypeError("Invalid paired comparison difference");
  }
  return { holding_mean_s, no_holding_mean_s, difference_s, range_s, runs_used };
}

// Validate a response for `connectionId`; throws on the first bad field
export function parsePairedComparison(value: unknown, connectionId: string): PairedComparison {
  if (typeof value !== "object" || value === null) {
    throw new TypeError("Invalid paired comparison response");
  }
  const body = value as Fields;
  const { replications, confidence_level } = fieldsOf(body.statistics);
  if (body.connection_id !== connectionId) {
    throw new TypeError("Paired comparison is for another connection");
  }
  // The chart's labels describe this metric only
  if (body.metric !== "time_to_depart_s") throw new TypeError("Invalid paired comparison metric");
  if (typeof body.holding_strategy !== "string" || body.holding_strategy === "") {
    throw new TypeError("Invalid paired comparison strategy");
  }
  if (!isRunCount(replications)) {
    throw new TypeError("Invalid paired comparison replications");
  }
  if (!isFiniteNumber(confidence_level) || confidence_level <= 0 || confidence_level >= 1) {
    throw new TypeError("Invalid paired comparison confidence level");
  }
  const holding = parseBuckets(body.holding, "holding");
  const noHolding = parseBuckets(body.no_holding, "no-holding");
  // Both sides cover the same passengers, so their buckets must match
  if (holding.length !== noHolding.length
    || !holding.every((bucket, index) => coversSamePassengers(bucket, noHolding[index]))) {
    throw new TypeError("Paired comparison strategies have different buckets");
  }
  return {
    holdingStrategy: body.holding_strategy, replications, confidenceLevel: confidence_level,
    holding, noHolding, difference: parseDifference(body),
    summaryRanges: parseSummaryRanges(body.summary_ranges),
  };
}

// True when both strategies gave the same result in every bucket. With no average
// anywhere, nothing was measured, so nothing can be said
export function holdingChangedNothing({ holding, noHolding }: PairedComparison): boolean {
  const measured = holding.some((bucket) => bucket.mean_s !== null);
  return measured && JSON.stringify(holding) === JSON.stringify(noHolding);
}

// Passengers the run end cut short with either strategy; nobody is in two of the counts
export const cutShortCount = (point: AveragedPoint): number =>
  point.left_out + point.holding_capped + point.no_holding_capped;

// True when enough of the bucket was cut short to mark it (#545). Whole numbers, so
// exactly 5% always counts
export const isCutShort = (point: AveragedPoint): boolean =>
  point.passengers > 0 && cutShortCount(point) * 100 >= CUT_SHORT_PERCENT * point.passengers;

/**
 * One point per 5-minute bucket over `[0, duration_s]` seconds. Buckets the API
 * leaves out become gaps, and one that starts at the run end is dropped.
 */
export function averagedSeries(
  { holding, noHolding }: PairedComparison,
  duration_s: number,
): AveragedPoint[] {
  if (!(duration_s > 0)) return [];
  const holdingByStart = new Map(holding.map((bucket) => [bucket.start_s, bucket]));
  const noHoldingByStart = new Map(noHolding.map((bucket) => [bucket.start_s, bucket]));
  return Array.from({ length: Math.ceil(duration_s / COMPARISON_BUCKET_S) }, (_, index) => {
    const time_s = index * COMPARISON_BUCKET_S;
    const held = holdingByStart.get(time_s);
    const base = noHoldingByStart.get(time_s);
    return {
      time_s,
      end_s: Math.min(time_s + COMPARISON_BUCKET_S, duration_s),
      runs_used: held?.runs_used ?? 0,
      holding_mean_s: held?.mean_s ?? null,
      holding_range_s: held?.range_s ?? null,
      no_holding_mean_s: base?.mean_s ?? null,
      no_holding_range_s: base?.range_s ?? null,
      holding_capped: held?.capped ?? 0,
      no_holding_capped: base?.capped ?? 0,
      left_out: held?.left_out ?? 0,
      passengers: held?.passengers ?? 0,
    };
  });
}

/**
 * Run the pairs with the given settings; throws the same errors as `runSimulation`.
 * The API picks the confidence level.
 */
export function runPairedComparison(
  connectionId: string,
  settings: RunSettings,
  options: RunSimulationOptions,
): Promise<PairedComparison> {
  return requestRun("/simulation/paired-comparison", connectionId, settings, options,
    (payload) => parsePairedComparison(payload, connectionId),
    { replications: PAIRED_REPLICATIONS });
}
