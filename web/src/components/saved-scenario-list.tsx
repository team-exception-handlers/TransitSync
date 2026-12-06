// AI contribution: 50% or more AI-generated
/**
 * Saved scenarios in the Run settings panel (#469): listed by name, each with
 * Load (puts its settings into the controls) and Delete (asks first).
 *
 * Loading only changes the draft, like any other control: nothing runs until
 * "Run scenario" is clicked.
 */
import { useId } from "react";

import type { RunSettings } from "../types/runSettings";
import { sortedScenarios, useSavedScenariosStore } from "../store/useSavedScenariosStore";

interface SavedScenarioListProps {
  /** Applies a saved scenario's settings to the draft. */
  onLoad: (settings: RunSettings) => void;
  /** Asks the user to confirm a delete; window.confirm by default. */
  confirmDelete?: (name: string) => boolean;
}

function defaultConfirm(name: string): boolean {
  return globalThis.confirm(`Delete the saved scenario "${name}"?`);
}

export function SavedScenarioList({
  onLoad, confirmDelete = defaultConfirm,
}: Readonly<SavedScenarioListProps>) {
  const titleId = useId();
  const scenarios = useSavedScenariosStore((state) => state.scenarios);
  const remove = useSavedScenariosStore((state) => state.remove);
  const list = sortedScenarios(scenarios);

  return (
    <section className="saved-scenarios" aria-labelledby={titleId}>
      <h3 id={titleId} className="saved-scenarios-title">Saved scenarios</h3>
      {list.length === 0 ? (
        <p className="run-settings-note">No saved scenarios yet.</p>
      ) : (
        <ul className="saved-scenarios-list">
          {list.map((scenario) => (
            <li key={scenario.name}>
              <span className="saved-scenario-name">{scenario.name}</span>
              <button type="button" className="playback-button"
                aria-label={`Load ${scenario.name}`}
                onClick={() => onLoad(scenario.settings)}>
                Load
              </button>
              <button type="button" className="playback-button"
                aria-label={`Delete ${scenario.name}`}
                onClick={() => { if (confirmDelete(scenario.name)) remove(scenario.name); }}>
                Delete
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
