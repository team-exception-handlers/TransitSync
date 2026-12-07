// AI contribution: 50% or more AI-generated

export interface ConnectionDistribution {
  /** Bin bounds and percentiles are unrounded seconds, counts are passengers. */
  bins: { lower_s: number; upper_s: number; count: number }[];
  observed_count: number;
  incomplete_count: number;
  overflow_count: number;
  median_s: number | null;
  p95_s: number | null;
}

const isTime = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0;

const isCount = (value: unknown): value is number =>
  isTime(value) && Number.isSafeInteger(value);

/** Reject another run, malformed bins, or inconsistent passenger totals. */
export function parseConnectionDistribution(
  value: unknown,
  runId: string,
): ConnectionDistribution {
  if (typeof value !== "object" || value === null) {
    throw new TypeError("Invalid run results");
  }
  const body = value as Record<string, unknown>;
  const data = body.connection_time_distribution as ConnectionDistribution | undefined;
  if (body.run_id !== runId || typeof data !== "object" || data === null) {
    throw new TypeError("Run results do not match the requested run");
  }
  const validBins = hasContiguousBins(data.bins);
  const validCounts = isCount(data.observed_count)
    && isCount(data.incomplete_count) && isCount(data.overflow_count);
  // Null percentiles mean no completed observations, never a zero-second wait.
  const validPercentiles = data.observed_count === 0
    ? data.median_s === null && data.p95_s === null
    : isTime(data.median_s) && isTime(data.p95_s)
      && data.median_s <= data.p95_s;
  if (!validBins || !validCounts || !validPercentiles) {
    throw new TypeError("Invalid connection-time distribution");
  }
  const accounted = data.bins.reduce((total, bin) => total + bin.count, 0)
    + data.overflow_count;
  if (accounted !== data.observed_count) {
    throw new TypeError("Connection-time counts are inconsistent");
  }
  return data;
}

/**
 * Accept nonempty, contiguous intervals starting at zero.
 * The API defines the number and width of bins; counts remain whole passengers.
 */
function hasContiguousBins(
  value: unknown,
): value is ConnectionDistribution["bins"] {
  if (!Array.isArray(value) || value.length === 0) return false;

  let previousUpper = 0;
  for (const bin of value) {
    if (typeof bin !== "object" || bin === null
      || !isTime(bin.lower_s) || !isTime(bin.upper_s)
      || !isCount(bin.count)
      || bin.lower_s !== previousUpper
      || bin.upper_s <= bin.lower_s) {
      return false;
    }
    previousUpper = bin.upper_s;
  }
  return true;
}

/** Both distributions use one set of boundaries and a shared passenger scale. */
export interface DistributionPair {
  holding: ConnectionDistribution;
  noHolding: ConnectionDistribution;
}

/** Exact API boundaries must agree; never silently combine incompatible bins. */
export function sameConnectionBins(
  first: ConnectionDistribution,
  second: ConnectionDistribution,
): boolean {
  return first.bins.length === second.bins.length
    && first.bins.every((bin, index) =>
      bin.lower_s === second.bins[index].lower_s
      && bin.upper_s === second.bins[index].upper_s);
}

/** Validate the extra paired payload using the existing single-run validator. */
export function parseDistributionPair(
  value: unknown,
  holdingRunId: string | undefined,
  noHoldingRunId: string | undefined,
): DistributionPair {
  if (typeof value !== "object" || value === null
    || !holdingRunId || !noHoldingRunId) {
    throw new TypeError("Invalid comparison distributions");
  }
  const body = value as Record<string, unknown>;
  const holding = parseConnectionDistribution({
    run_id: holdingRunId,
    connection_time_distribution: body.holding,
  }, holdingRunId);
  const noHolding = parseConnectionDistribution({
    run_id: noHoldingRunId,
    connection_time_distribution: body.no_holding,
  }, noHoldingRunId);
  if (!sameConnectionBins(holding, noHolding)) {
    throw new TypeError("Comparison histogram bins differ");
  }
  return { holding, noHolding };
}