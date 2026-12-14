// AI contribution: 50% or more AI-generated
/**
 * Fixed onboarding examples for the Scenario setup view (#472).
 *
 * It applies one existing run-settings patch and rewinds the shared playback
 * clock. No run is started, because the user should review or edit the example
 * before explicitly choosing "Run scenario".
 */
import { useId } from "react";
import { scenarioExamples, type ResolvedScenarioExample } from "../lib/scenario-presets";
import { usePlaybackStore } from "../store/use-playback-store";
import { useRunSettingsStore } from "../store/use-run-settings-store";
import type { ScenarioPreset } from "../types/run-settings";

interface ExamplePickerProps {
  /** Current values returned by GET /scenario/presets. */
  presets: readonly ScenarioPreset[];
}

/** Render available example cards and apply the selected preset to the draft. */
export function ExamplePicker({ presets }: Readonly<ExamplePickerProps>) {
  const groupName = useId();
  const draft = useRunSettingsStore((state) => state.draft);
  const update = useRunSettingsStore((state) => state.update);
  const examples = scenarioExamples(presets);

  function selectedExample(): ResolvedScenarioExample | null {
    return examples.find((example) =>
      (Object.keys(example.patch) as (keyof typeof draft)[])
        .every((key) => draft[key] === example.patch[key]),
    ) ?? null;
  }

  function choose(example: ResolvedScenarioExample) {
    update(example.patch);
    usePlaybackStore.getState().pause();
    usePlaybackStore.getState().seek(0);
  }

  function selected(example: ResolvedScenarioExample): boolean {
    return selectedExample()?.name === example.name;
  }

  const chosen = selectedExample();

  return (
    <>
      <fieldset className="preset-picker example-picker">
        <legend>Examples</legend>
        {examples.map((example) => (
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
