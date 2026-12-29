// AI contribution: 50% or more AI-generated
/**
 * Name field and Save button of the Run settings panel (#468). Saves the
 * current draft under the chosen name in the browser, and asks before
 * replacing a scenario that already has that name.
 */
import { useId, useState, type FormEvent } from "react";

import { scenarioName, useSavedScenariosStore } from "../store/use-saved-scenarios-store";
import { useRunSettingsStore } from "../store/use-run-settings-store";

interface SaveScenarioProps {
  /** Asks the user to confirm a replacement; window.confirm by default. */
  confirmReplace?: (name: string) => boolean;
}

function defaultConfirm(name: string): boolean {
  return globalThis.confirm(`A scenario named "${name}" is already saved. Replace it?`);
}

export function SaveScenario({ confirmReplace = defaultConfirm }: Readonly<SaveScenarioProps>) {
  const inputId = useId();
  const [name, setName] = useState("");
  const [status, setStatus] = useState<string | null>(null);
  const key = scenarioName(name);

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (key === "") return;
    const { scenarios, save } = useSavedScenariosStore.getState();
    if (Object.hasOwn(scenarios, key) && !confirmReplace(key)) {
      setStatus(`"${key}" was not replaced.`);
      return;
    }
    // Read the draft at save time so the latest control values are stored.
    save(key, useRunSettingsStore.getState().draft);
    setStatus(`Saved "${key}".`);
  }

  return (
    <form className="save-scenario" onSubmit={onSubmit}>
      <label htmlFor={inputId}>Scenario name</label>
      <input id={inputId} className="setting-entry save-scenario-name" type="text"
        value={name} maxLength={60}
        onChange={(event) => { setName(event.target.value); setStatus(null); }} />
      <button type="submit" className="playback-button" disabled={key === ""}>Save</button>
      {/* <output> is natively a status region, so no ARIA role is needed (Sonar S6819) */}
      {status !== null && <output className="run-settings-note">{status}</output>}
    </form>
  );
}
