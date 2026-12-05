// AI contribution: 50% or more AI-generated
/**
 * Fixed onboarding examples for the Scenario setup view (#472).
 *
 * It applies one existing run-settings patch and rewinds the shared playback
 * clock. No run is started, because the user should review or edit the example
 * before explicitly choosing "Run scenario".
 */
import { useId } from "react";
import { SCENARIO_EXAMPLES, type ScenarioExample } from "../lib/scenario-presets";
import { usePlaybackStore } from "../store/usePlaybackStore";
import { useRunSettingsStore } from "../store/useRunSettingsStore";

/** Render three named cards and apply the selected card to the draft. */
export function ExamplePicker() {
  const groupName = useId();
  const draft = useRunSettingsStore((state) => state.draft);
  const update = useRunSettingsStore((state) => state.update);

  function selectedExample(): ScenarioExample | null {
    return SCENARIO_EXAMPLES.find((example) =>
      (Object.keys(example.patch) as (keyof typeof draft)[])
        .every((key) => draft[key] === example.patch[key]),
    ) ?? null;
  }

  function choose(example: ScenarioExample) {
    update(example.patch);
    usePlaybackStore.getState().pause();
    usePlaybackStore.getState().seek(0);
  }

  function selected(example: ScenarioExample): boolean {
    return selectedExample()?.name === example.name;
  }

  const chosen = selectedExample();

  return (
    <>
      <fieldset className="preset-picker example-picker">
        <legend>Examples</legend>
        {SCENARIO_EXAMPLES.map((example) => (
          <label key={example.name} className="strategy-option">
            <input type="radio" name={groupName} checked={selected(example)}
              onChange={() => choose(example)} />
            <span className="strategy-text">
              {example.label}
              <small>{example.description}</small>
            </span>
          </label>
        ))}
      </fieldset>
      {chosen !== null && (
        <p className="example-selection" aria-live="polite">
          <strong>{chosen.label} selected:</strong> {chosen.description}
        </p>
      )}
    </>
  );
}
