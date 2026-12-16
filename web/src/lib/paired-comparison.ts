// AI contribution: 50% or more AI-generated
/**
 * Holding versus no holding averaged over several random seeds (US-6.2, #276).
 *
 * An Adapter from `/simulation/paired-comparison` to chart points: each
 * strategy's mean time to depart per 5-minute bucket, with its confidence range.
 * Time to depart runs from leaving the feeder train to leaving on the connecting
 * one, so it is not the delay that `comparison-series.ts` plots.
 */
import type { RunSettings } from "../types/run-settings";
import { COMPARISON_BUCKET_S } from "./comparison-series";
import { requestRun, type RunSimulationOptions } from "./simulation-api";

// Pairs of runs per request; ten one-hour pairs fit the API's time limit
export const PAIRED_REPLICATIONS = 10;

// Lower and upper end, in seconds
export type ConfidenceRange = readonly [number, number];

// One strategy's result for passengers who got off in one 5-minute bucket
export interface StrategyBucket {
  // Seconds from run start
  start_s: number;
  // Runs that had a passenger here; the others are left out of the mean
  runs_used: number;
  mean_s: number;
  // Null when fewer than two replications had a passenger here
  range_s: ConfidenceRange | null;
}

// The checked response; both strategies have the same buckets
export interface PairedComparison {
  holdingStrategy: string;
  replications: number;
  // A fraction, for example 0.95
  confidenceLevel: number;
  holding: readonly StrategyBucket[];
  noHolding: readonly StrategyBucket[];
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
}

type Fields = Record<string, unknown>;

// An object's fields, or none for anything else
const fieldsOf = (value: unknown): Fields =>
  (typeof value === "object" && value !== null ? value : {}) as Fields;

const isFiniteNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

// A whole number of runs, at least one
const isRunCount = (value: unknown): value is number =>
  isFiniteNumber(value) && Number.isInteger(value) && value >= 1;

// Null, or two ends with the mean between them; equal ends are a real range
function isRangeOrNull(value: unknown, mean_s: number): value is ConfidenceRange | null {
  if (value === null) return true;
  return Array.isArray(value) && value.length === 2 && value.every(isFiniteNumber)
    && value[0] <= mean_s && mean_s <= value[1];
}

// A start off the 5-minute grid would match no chart point and vanish
function parseBucket(value: unknown, side: string): StrategyBucket {
  const { start_s, replications_used: runs_used, mean_s, confidence_interval_s: range_s } = fieldsOf(value);
  const startsOnGrid = isFiniteNumber(start_s) && start_s >= 0 && start_s % COMPARISON_BUCKET_S === 0;
  if (!startsOnGrid || !isRunCount(runs_used)
    || !isFiniteNumber(mean_s) || !isRangeOrNull(range_s, mean_s)) {
    throw new TypeError(`Invalid ${side} bucket`);
  }
  return { start_s, runs_used, mean_s, range_s };
}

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
    || holding.some((bucket, index) => bucket.start_s !== noHolding[index].start_s)) {
    throw new TypeError("Paired comparison strategies have different buckets");
  }
  return {
    holdingStrategy: body.holding_strategy, replications, confidenceLevel: confidence_level,
    holding, noHolding,
  };
}

// True when both strategies gave the same average and range in every bucket
export function holdingChangedNothing({ holding, noHolding }: PairedComparison): boolean {
  return holding.length > 0 && JSON.stringify(holding) === JSON.stringify(noHolding);
}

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
