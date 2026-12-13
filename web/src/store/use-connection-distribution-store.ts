// AI contribution: 50% or more AI-generated
/**
 * Load the histogram and time-band breakdown from one cached run request.
 * Keep their validation independent so one malformed section cannot hide the other.
 */
import { create } from "zustand";
import { configuredApiUrl } from "../lib/simulation-api";
import {
  parseConnectionDistribution,
  type ConnectionDistribution,
} from "../lib/connection-distribution";
import { parseTimeOfDayResults, type TimeOfDayResults } from "../lib/time-of-day-results";

export { parseConnectionDistribution } from "../lib/connection-distribution";
export type { ConnectionDistribution } from "../lib/connection-distribution";

interface DistributionState {
  runId: string | null;
  data: ConnectionDistribution | null;
  error: string | null;
  timeOfDay: TimeOfDayResults | null;
  timeOfDayError: string | null;
  load: (runId: string, signal: AbortSignal) => Promise<void>;
}

const HISTOGRAM_ERROR = "Could not load connection times. Run the scenario again.";
const TIME_OF_DAY_ERROR = "Could not load time-of-day results. Run the scenario again.";

/** Read each section without letting its validation error affect the other chart. */
function readSection<T>(parse: () => T): T | null {
  try {
    return parse();
  } catch {
    return null;
  }
}

/** Convert each API section into its own data or user-facing error. */
function readResults(value: unknown, runId: string) {
  const data = readSection(() => parseConnectionDistribution(value, runId));
  const timeOfDay = readSection(() => parseTimeOfDayResults(value, runId));
  return {
    data, error: data ? null : HISTOGRAM_ERROR,
    timeOfDay, timeOfDayError: timeOfDay ? null : TIME_OF_DAY_ERROR,
  };
}

/**
 * Keep results keyed by run ID. Aborted or superseded requests cannot publish.
 * The view also checks the key so an old chart cannot flash before its effect.
 */
export const useConnectionDistributionStore = create<DistributionState>((set, get) => ({
  runId: null,
  data: null,
  error: null,
  timeOfDay: null,
  timeOfDayError: null,
  load: async (runId, signal) => {
    if (signal.aborted) return;
    const current = get();
    if (current.runId === runId && current.data !== null && current.timeOfDay !== null) return;
    set({ runId, data: null, error: null, timeOfDay: null, timeOfDayError: null });
    try {
      const baseUrl = configuredApiUrl();
      if (baseUrl === null) throw new Error("Simulation API is not configured");
      const response = await fetch(
        `${baseUrl}/simulation/runs/${runId}/results`, { signal },
      );
      if (!response.ok) throw new Error("Run results are unavailable");
      const value: unknown = await response.json();
      if (!signal.aborted && get().runId === runId) set(readResults(value, runId));
    } catch {
      // Server details and network exceptions stay out of the user message.
      if (!signal.aborted && get().runId === runId) {
        set({ error: HISTOGRAM_ERROR, timeOfDayError: TIME_OF_DAY_ERROR });
      }
    }
  },
}));
