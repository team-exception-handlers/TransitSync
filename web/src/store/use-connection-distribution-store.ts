// AI contribution: 50% or more AI-generated
/**
 * Load the connection-time histogram from the cached results for a simulation run.
 */
import { create } from "zustand";
import { configuredApiUrl } from "../lib/simulation-api";
import {
  parseConnectionDistribution,
  type ConnectionDistribution,
} from "../lib/connection-distribution";

export { parseConnectionDistribution } from "../lib/connection-distribution";
export type { ConnectionDistribution } from "../lib/connection-distribution";

interface DistributionState {
  runId: string | null;
  data: ConnectionDistribution | null;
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
  error: null,
  load: async (runId, signal) => {
    if (signal.aborted) return;
    const current = get();
    // Reopening Results can reuse a successful load and retry a failed one.
    if (current.runId === runId && current.data !== null) return;
    const load = ++latestLoad;
    const isCurrent = () => !signal.aborted && load === latestLoad;
    set({ runId, data: null, error: null });
    try {
      const baseUrl = configuredApiUrl();
      if (baseUrl === null) throw new Error("Simulation API is not configured");
      const response = await fetch(
        `${baseUrl}/simulation/runs/${encodeURIComponent(runId)}/results`, { signal },
      );
      if (!response.ok) throw new Error("Run results are unavailable");
      const data = parseConnectionDistribution(await response.json(), runId);
      if (isCurrent()) set({ data });
    } catch {
      // Server details and network exceptions stay out of the user message.
      if (isCurrent()) {
        set({ error: "Could not load connection times. Run the scenario again." });
      }
    }
  },
}));
