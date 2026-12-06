// AI contribution: 50% or more AI-generated
/**
 * Load completed-transfer statistics for the active cached run.
 * Validate API defined contiguous bins and reuse latest successful result
 */
import { create } from "zustand";
import { configuredApiUrl } from "../lib/simulation-api";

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

interface DistributionState {
  runId: string | null;
  data: ConnectionDistribution | null;
  error: string | null;
  load: (runId: string, signal: AbortSignal) => Promise<void>;
}

/**
 * Keep results keyed by run ID. Aborted or superseded requests cannot publish.
 * The view also checks the key so an old chart cannot flash before its effect.
 */
export const useConnectionDistributionStore = create<DistributionState>((set, get) => ({
  runId: null,
  data: null,
  error: null,
  load: async (runId, signal) => {
    if (signal.aborted) return;
    const current = get();
    if (current.runId === runId && current.data !== null) return;
    set({ runId, data: null, error: null });
    try {
      const baseUrl = configuredApiUrl();
      if (baseUrl === null) throw new Error("Simulation API is not configured");
      const response = await fetch(
        `${baseUrl}/simulation/runs/${runId}/results`, { signal },
      );
      if (!response.ok) throw new Error("Run results are unavailable");
      const data = parseConnectionDistribution(await response.json(), runId);
      if (!signal.aborted && get().runId === runId) set({ data });
    } catch {
      // Server details and network exceptions stay out of the user message.
      if (!signal.aborted && get().runId === runId) {
        set({ error: "Could not load connection times. Run the scenario again." });
      }
    }
  },
}));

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