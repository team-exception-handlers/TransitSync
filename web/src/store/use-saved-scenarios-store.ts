// AI contribution: 50% or more AI-generated
/**
 * Scenarios the user saved by name (#468), then listed, loaded and deleted
 * (#469). They are kept in the browser's localStorage through Zustand's
 * persist middleware, so they survive a reload without a backend or a new
 * library.
 *
 * Names are trimmed before use, so "Peak " and "Peak" are the same scenario.
 * Saving under an existing name replaces it; the panel asks first.
 */
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import type { RunSettings } from "../types/run-settings";

/** Key in localStorage; bump the version below if the stored shape changes. */
export const SAVED_SCENARIOS_KEY = "transitsync.saved-scenarios";

/** One saved scenario: the run settings and when they were saved. */
export interface SavedScenario {
  name: string;
  settings: RunSettings;
  /** ISO timestamp of the last save. */
  savedAt: string;
}

interface SavedScenariosStore {
  // Saved scenarios keyed by their trimmed name.
  scenarios: Readonly<Record<string, SavedScenario>>;
  // Save a copy of `settings` under `name`, replacing any scenario with that name.
  // Returns false (and saves nothing) when the name is blank.
  save: (name: string, settings: RunSettings) => boolean;
  // Delete the scenario saved under `name`; does nothing if there is none.
  remove: (name: string) => void;
}

/** The name a scenario is stored under. */
export function scenarioName(name: string): string {
  return name.trim();
}

export const useSavedScenariosStore = create<SavedScenariosStore>()(
  persist(
    (set) => ({
      scenarios: {},

      save: (name, settings) => {
        const key = scenarioName(name);
        if (key === "") return false;
        // A copy, so later edits to the draft cannot change what was saved.
        const scenario: SavedScenario = {
          name: key, settings: { ...settings }, savedAt: new Date().toISOString(),
        };
        set((state) => ({ scenarios: { ...state.scenarios, [key]: scenario } }));
        return true;
      },

      remove: (name) => set((state) => {
        const key = scenarioName(name);
        if (!Object.hasOwn(state.scenarios, key)) return state;
        const scenarios = { ...state.scenarios };
        delete scenarios[key];
        return { scenarios };
      }),
    }),
    {
      name: SAVED_SCENARIOS_KEY,
      version: 1,
      storage: createJSONStorage(() => localStorage),
      // Only the data is stored, never the functions.
      partialize: (state) => ({ scenarios: state.scenarios }),
    },
  ),
);

/** Saved scenarios sorted by name, as the list shows them. */
export function sortedScenarios(scenarios: Readonly<Record<string, SavedScenario>>): SavedScenario[] {
  return Object.values(scenarios).sort((a, b) => a.name.localeCompare(b.name));
}
