// AI contribution: 50% or more AI-generated
/**
 * Load the histogram and final passenger totals from one cached run response.
 * Validate each section independently so one can survive a problem with the other.
 */
import { create } from "zustand";
import { configuredApiUrl } from "../lib/simulation-api";
import { isPassengerMetrics } from "../lib/passenger-metrics";
import type { PassengerMetrics } from "../types/stationView";
import {
  parseConnectionDistribution,
  type ConnectionDistribution,
} from "../lib/connection-distribution";

export { parseConnectionDistribution } from "../lib/connection-distribution";
export type { ConnectionDistribution } from "../lib/connection-distribution";

interface DistributionState {
  runId: string | null;
  data: ConnectionDistribution | null;
  passengerMetrics: PassengerMetrics | null;
  error: string | null;
  load: (runId: string, signal: AbortSignal) => Promise<void>;
}

// A switch away and back can leave two requests for the same run in flight.
let latestLoad = 0;

/**
 * Keep results keyed by run ID. Aborted or superseded requests cannot publish.
 * The view also checks the key so an old chart cannot flash before its effect.
 */
export const useConnectionDistributionStore = create<DistributionState>((set, get) => ({
  runId: null,
  data: null,
  passengerMetrics: null,
  error: null,
  load: async (runId, signal) => {
    if (signal.aborted) return;
    const current = get();
    // Reopening Results can reuse a successful load and retry a failed one.
    if (current.runId === runId && current.data !== null) return;
    const load = ++latestLoad;
    const isCurrent = () => !signal.aborted && load === latestLoad;
    set({ runId, data: null, passengerMetrics: null, error: null });
    let passengerMetrics: PassengerMetrics | null = null;
    try {
      const baseUrl = configuredApiUrl();
      if (baseUrl === null) throw new Error("Simulation API is not configured");
      const response = await fetch(
        `${baseUrl}/simulation/runs/${encodeURIComponent(runId)}/results`, { signal },
      );
      if (!response.ok) throw new Error("Run results are unavailable");
      const body = await response.json() as { run_id?: unknown; passenger_metrics?: unknown } | null;
      // Read final totals before parsing the histogram so valid totals survive a bad chart.
      if (body?.run_id === runId && isPassengerMetrics(body.passenger_metrics)) {
        passengerMetrics = body.passenger_metrics;
      }
      const data = parseConnectionDistribution(body, runId);
      if (isCurrent()) set({ data, passengerMetrics });
    } catch {
      // Server details and network exceptions stay out of the user message.
      if (isCurrent()) {
        set({ passengerMetrics, error: "Could not load connection times. Run the scenario again." });
      }
    }
  },
}));
