// AI contribution: 50% or more AI-generated
/**
 * The holding and no-holding runs shown side by side on the Compare screen
 * (US-4.1, #230).
 *
 * This store only holds the loaded pair, its loading status and the passenger
 * followed in both panels (#238). It has no playback state: both panels read
 * the time from `usePlaybackStore`, so one clock (Observer pattern) drives
 * both and they can never drift apart.
 *
 * It also keeps the average over several runs of the same pair (US-6.2, #276)
 * and the max hold recommended for it (US-12.1, #476), so a new pair clears both.
 */
import { create } from "zustand";

import { type MaxHoldRecommendation, requestMaxHoldRecommendation } from "../lib/max-hold-recommendation";
import { type PairedComparison, runPairedComparison } from "../lib/paired-comparison";
import { buildRunRequest } from "../lib/run-settings";
import {
  configuredApiUrl,
  type ComparisonRunner,
  type PassengerSplit,
  type StartingConditions,
} from "../lib/simulation-api";
import type { StationViewData } from "../types/station-view";
import type { RunSettings } from "../types/run-settings";
import type { DistributionPair } from "../lib/connection-distribution";
import type { SimulationSummary } from "../lib/simulation-summary";
import type { TimeToDepartMeans } from "../lib/time-to-depart";

/** Nothing requested yet, a request in flight, a pair shown, or the last request failed. */
export type ComparisonStatus = "idle" | "loading" | "ready" | "error";

/** The chart under the panels: the pair shown, or the average over several runs. */
export type ChartView = "single" | "averaged";

/** The averaged runs of the pair now shown. */
type AveragedRuns =
  | { status: "idle" | "loading" }
  | { status: "ready"; comparison: PairedComparison }
  | { status: "error"; error: string };

/** The max hold recommended for the pair now shown. */
export type Recommendation =
  | { status: "idle" | "loading" }
  | { status: "ready"; result: MaxHoldRecommendation }
  | { status: "error"; error: string };

interface ComparisonStore {
  // Connection and request body behind the pair now shown; null before the first load.
  connectionId: string | null;
  settingsKey: string | null;
  // The settings that gave this pair, so its averaged runs use the same ones.
  settings: RunSettings | null;
  chartView: ChartView;
  averaged: AveragedRuns;
  recommendation: Recommendation;
  holding: StationViewData | null;
  noHolding: StationViewData | null;
  holdingStrategy: string | null;
  startingConditions: StartingConditions | null;
  // Who holding helped or harmed in this pair (#285); null before the first load.
  passengerSplit: PassengerSplit | null;
  // Average time to depart of both runs (#278); also null when nobody was compared.
  timeToDepart: TimeToDepartMeans | null;
  distributions: DistributionPair | null;
  // US-12.1 summary board; null before the first load or from an older API.
  summary: SimulationSummary | null;
  status: ComparisonStatus;
  // User-facing reason for the last failure; null unless status is "error".
  error: string | null;
  // Passenger followed in both panels (#238); null when nobody is picked.
  // Keyed IDs (#240) name the same person in both runs, so one ID is enough.
  selectedPassengerId: string | null;
  // Pick a passenger drawn in either run, or pass null to stop following.
  selectPassenger: (passengerId: string | null) => void;
  // Fetch both runs for these settings. Resolves true only when a new pair is
  // now shown; a pair already loaded for the same request is reused.
  loadComparison: (
    connectionId: string,
    settings: RunSettings,
    runner: ComparisonRunner,
    signal?: AbortSignal,
  ) => Promise<boolean>;
  showChart: (chartView: ChartView) => void;
  // Average the pair now shown over several seeds; takes about a minute.
  runAveraged: () => Promise<void>;
  // Try every allowed max hold on the pair now shown; takes about a minute.
  recommendMaxHold: () => Promise<void>;
}

/** Empty state, also used by tests to reset the store between cases. */
export const EMPTY_COMPARISON = {
  connectionId: null,
  settingsKey: null,
  settings: null,
  chartView: "single",
  averaged: { status: "idle" },
  recommendation: { status: "idle" },
  holding: null,
  noHolding: null,
  holdingStrategy: null,
  startingConditions: null,
  passengerSplit: null,
  timeToDepart: null,
  status: "idle",
  error: null,
  selectedPassengerId: null,
  distributions: null,
  summary: null,
} as const satisfies Omit<ComparisonStore, "loadComparison" | "selectPassenger" | "showChart" | "runAveraged" | "recommendMaxHold">;

// Numbers every load that really starts, so only the newest one may publish.
let latestLoad = 0;

export const useComparisonStore = create<ComparisonStore>((set, get) => ({
  ...EMPTY_COMPARISON,

  loadComparison: async (connectionId, settings, runner, signal) => {
    // The request body is the key: two settings objects that send the same
    // body give the same runs, so the pair on screen can be reused.
    const settingsKey = JSON.stringify(buildRunRequest(connectionId, settings));
    if (signal?.aborted) return false;
    const loaded = get();
    if (loaded.holding !== null && loaded.settingsKey === settingsKey) {
      // The pair on screen is the one asked for. A load for other settings
      // may have been abandoned or failed meanwhile, so drop anything still
      // in flight and clear its "loading" or "error" status.
      latestLoad += 1;
      if (loaded.status !== "ready") set({ status: "ready", error: null });
      return false;
    }
    const load = ++latestLoad;
    // An aborted request (the user left the screen or changed connection) and
    // a request overtaken by a newer one are both dropped without a trace.
    const isCurrent = () => load === latestLoad && !signal?.aborted;
    // An aborted load that no newer one replaced must not leave the status at
    // "loading". It falls back to "ready" only when the pair in the store is
    // for this connection; a pair for another connection is hidden on screen,
    // so "ready" would describe runs the user cannot see.
    const dropLoad = () => {
      if (load !== latestLoad) return false;
      const shown = get();
      const pairIsForThisConnection = shown.holding !== null && shown.connectionId === connectionId;
      set({ status: pairIsForThisConnection ? "ready" : "idle" });
      return false;
    };
    set({ status: "loading", error: null });
    try {
      const pair = await runner(connectionId, settings, signal);
      if (!isCurrent()) return dropLoad();
      set({
        connectionId,
        settingsKey,
        settings,
        // The chosen chart stays open, but its average was for the old pair
        averaged: { status: "idle" },
        recommendation: { status: "idle" },
        holding: pair.holding,
        noHolding: pair.noHolding,
        holdingStrategy: pair.holdingStrategy,
        startingConditions: pair.startingConditions,
        passengerSplit: pair.passengerSplit,
        timeToDepart: pair.timeToDepart,
        status: "ready",
        // A new pair may not hold the followed passenger, so start unpicked
        selectedPassengerId: null,
        distributions: pair.distributions ?? null,
        summary: pair.summary ?? null,
      });
      return true;
    } catch (error) {
      if (!isCurrent()) return dropLoad();
      // The previous pair stays on screen; only the failure is reported.
      const reason = error instanceof Error ? error.message : String(error);
      set({ status: "error", error: reason });
      return false;
    }
  },

  showChart: (chartView) => set({ chartView }),

  runAveraged: async () => {
    const { connectionId, settings } = get();
    const baseUrl = configuredApiUrl();
    if (connectionId === null || settings === null || baseUrl === null) return;
    // Only this request's own "loading" may be replaced: a new pair or a later
    // request has put something else there, so a late answer is dropped
    const loading: AveragedRuns = { status: "loading" };
    const publish = (averaged: AveragedRuns) => {
      if (get().averaged === loading) set({ averaged });
    };
    set({ averaged: loading });
    try {
      publish({ status: "ready", comparison: await runPairedComparison(connectionId, settings, { baseUrl }) });
    } catch (error) {
      publish({ status: "error", error: error instanceof Error ? error.message : String(error) });
    }
  },

  // Same rules as runAveraged: a new pair or a later request drops a late answer
  recommendMaxHold: async () => {
    const { connectionId, settings } = get();
    const baseUrl = configuredApiUrl();
    if (connectionId === null || settings === null || baseUrl === null) return;
    const loading: Recommendation = { status: "loading" };
    const publish = (recommendation: Recommendation) => {
      if (get().recommendation === loading) set({ recommendation });
    };
    set({ recommendation: loading });
    try {
      publish({ status: "ready", result: await requestMaxHoldRecommendation(connectionId, settings, { baseUrl }) });
    } catch (error) {
      publish({ status: "error", error: error instanceof Error ? error.message : String(error) });
    }
  },

  // Only a passenger the canvases draw (a track on the pair's connection) can
  // be picked. One found in a single run is still allowed: that panel rings
  // them and the other says they are not in its run.
  selectPassenger: (passengerId) => {
    const { holding, noHolding, connectionId } = get();
    const known = passengerId === null || [holding, noHolding].some((run) =>
      run?.passenger_tracks.some((track) =>
        track.passenger_id === passengerId && track.connection_id === connectionId));
    if (!known) throw new Error(`Unknown passenger: ${passengerId}`);
    set({ selectedPassengerId: passengerId });
  },
}));
