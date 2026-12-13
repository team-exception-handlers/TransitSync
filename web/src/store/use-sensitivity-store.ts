// AI contribution: 50% or more AI-generated
/**
 * Load the sensitivity sweep (Task 9.1.4) for the selected connection.
 * The sweep uses the connection's default settings, so results are keyed by
 * connection ID, not by run, and a rerun with other settings reuses them.
 */
import { create } from "zustand";
import { configuredApiUrl } from "../lib/simulation-api";
import {
  parseSensitivityAnalysis,
  type SensitivityAnalysis,
} from "../lib/sensitivity";

interface SensitivityState {
  connectionId: string | null;
  data: SensitivityAnalysis | null;
  error: string | null;
  load: (connectionId: string, signal: AbortSignal) => Promise<void>;
}

/** Aborted or superseded requests cannot publish, as in the distribution store. */
export const useSensitivityStore = create<SensitivityState>((set, get) => ({
  connectionId: null,
  data: null,
  error: null,
  load: async (connectionId, signal) => {
    if (signal.aborted) return;
    const current = get();
    if (current.connectionId === connectionId && current.data !== null) return;
    set({ connectionId, data: null, error: null });
    const isCurrent = () => !signal.aborted && get().connectionId === connectionId;
    try {
      const baseUrl = configuredApiUrl();
      if (baseUrl === null) throw new Error("Simulation API is not configured");
      const response = await fetch(
        `${baseUrl}/simulation/sensitivity/${encodeURIComponent(connectionId)}`,
        { signal },
      );
      if (!response.ok) throw new Error("Sensitivity results are unavailable");
      const data = parseSensitivityAnalysis(await response.json(), connectionId);
      if (isCurrent()) set({ data });
    } catch {
      // Server details and network exceptions stay out of the user message.
      if (isCurrent()) {
        set({ error: "Could not load the sensitivity results. Try again in a minute." });
      }
    }
  },
}));
