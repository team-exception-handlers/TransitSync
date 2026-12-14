// AI contribution: 50% or more AI-generated
// @vitest-environment jsdom
/**
 * Time-of-day preset picker on Scenario setup (#260 to #263): it lists the
 * API's presets, fills every control with the selected one, shows its
 * conditions, and the run request carries the preset and its values.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import App from "../../src/app";
import { PresetPicker } from "../../src/components/preset-picker";
import { ExamplePicker } from "../../src/components/example-picker";
import { RunSettingsPanel } from "../../src/components/run-settings-panel";
import { connectionRuns } from "../../src/data/connection-runs";
import { stationViewData } from "../../src/data/station-view-data";
import { DEFAULT_RUN_SETTINGS } from "../../src/lib/run-settings";
import type { ScenarioRunner } from "../../src/lib/simulation-api";
import { parseStationViewData } from "../../src/lib/validate-station-view";
import { usePlaybackStore } from "../../src/store/use-playback-store";
import { useRunSettingsStore } from "../../src/store/use-run-settings-store";
import { useViewStore } from "../../src/store/use-view-store";
import type { ScenarioPreset } from "../../src/types/run-settings";
import { AFTERNOON, MORNING, SUNDAY } from "../lib/preset-fixtures";

const draft = () => useRunSettingsStore.getState().draft;
const slider = (name: RegExp) => screen.getByRole("slider", { name }) as HTMLInputElement;
const runButton = () => screen.getByRole("button", { name: "Run scenario" }) as HTMLButtonElement;
const runner: ScenarioRunner = vi.fn(async () => parseStationViewData(stationViewData));

/** The picker above the panel, as Scenario setup lays them out. */
function Setup({ presets }: Readonly<{ presets: readonly ScenarioPreset[] }>) {
  return (
    <>
      <ExamplePicker presets={presets} />
      <PresetPicker presets={presets} />
      <RunSettingsPanel runner={runner} />
    </>
  );
}

beforeEach(() => {
  useRunSettingsStore.setState({ draft: DEFAULT_RUN_SETTINGS, applied: {} });
  usePlaybackStore.getState().setAvailableRuns(connectionRuns);
  usePlaybackStore.getState().selectConnection("mcgill-rem-green");
});
afterEach(cleanup);

describe("preset picker", () => {
  it("loads each fixed example and rewinds playback to the start", () => {
    usePlaybackStore.setState({ currentTime_s: 240, isPlaying: true, anchorTime_s: 240 });
    render(<Setup presets={[MORNING, AFTERNOON, SUNDAY]} />);

    fireEvent.click(screen.getByRole("radio", { name: /^Bad day/ }));

    expect(draft()).toMatchObject({
      preset: "weekday_morning",
      transfer_volume: 80,
      onboard_load: 450,
      walking_mean_s: 130,
      max_hold_time: 60,
      disruption_preset: "platform_delay",
      disruption_time_s: 120,
      disruption_magnitude: 60,
    });
    expect(usePlaybackStore.getState().currentTime_s).toBe(0);
    expect(usePlaybackStore.getState().isPlaying).toBe(false);
  });

  it("shows the afternoon peak values and selection summary for Busy peak", () => {
    render(<Setup presets={[MORNING, AFTERNOON, SUNDAY]} />);

    fireEvent.click(screen.getByRole("radio", { name: /^Busy peak/ }));

    expect(draft()).toMatchObject({
      preset: "weekday_afternoon",
      transfer_volume: 70,
      onboard_load: 400,
      walking_mean_s: 130,
      max_hold_time: 60,
      disruption_preset: "none",
    });
    expect(screen.getByText(/Busy peak selected:/)).toBeDefined();
    expect(slider(/Transfer volume/).value).toBe("70");
    expect(slider(/Onboard load/).value).toBe("400");
  });

  it("is hidden when the API listed no presets", () => {
    render(<Setup presets={[]} />);
    expect(screen.queryByRole("group", { name: "Time of day" })).toBeNull();
  });

  it("fills every control with the selected preset and lists its conditions", () => {
    render(<Setup presets={[MORNING, SUNDAY]} />);
    expect(screen.getByRole("radio", { name: /^Custom/ })).toHaveProperty("checked", true);

    fireEvent.click(screen.getByRole("radio", { name: /^Sunday morning/ }));

    expect(draft()).toMatchObject({
      preset: "sunday_morning", transfer_volume: 30, train_headway_s: 480,
      onboard_load: 120, walking_mean_s: 110, max_hold_time: 120,
    });
    expect(slider(/Time between trains/).value).toBe("480");
    const conditions = screen.getByLabelText("Sunday morning conditions");
    expect(conditions.textContent).toContain("Train frequencyevery 480 s");
    expect(conditions.textContent).toContain("Maximum hold120 s");

    // A different preset replaces the shown conditions (#262)
    fireEvent.click(screen.getByRole("radio", { name: /^Weekday morning peak/ }));
    expect(screen.getByLabelText("Weekday morning peak conditions").textContent)
      .toContain("Train frequencyTimetable");
    expect(screen.queryByLabelText("Sunday morning conditions")).toBeNull();
  });

  it("says when a control was changed after picking a preset", () => {
    render(<Setup presets={[MORNING]} />);
    fireEvent.click(screen.getByRole("radio", { name: /^Weekday morning peak/ }));
    expect(screen.queryByText(/Some values were changed/)).toBeNull();

    fireEvent.change(slider(/Onboard load/), { target: { value: "200" } });

    expect(screen.getByText(/Some values were changed/)).toBeDefined();
    expect(draft().preset).toBe("weekday_morning");
  });

  it("describes each window from its duration_s, not a fixed hour", () => {
    render(<Setup presets={[MORNING, { ...SUNDAY, duration_s: 7200 }]} />);

    expect(screen.getByRole("radio", { name: /^Weekday morning.*one hour/ })).toBeDefined();
    expect(screen.getByRole("radio", { name: /^Sunday morning.*2 hours/ })).toBeDefined();
  });

  it("goes back to the default window with Custom", () => {
    render(<Setup presets={[MORNING]} />);
    fireEvent.click(screen.getByRole("radio", { name: /^Weekday morning peak/ }));
    fireEvent.click(screen.getByRole("radio", { name: /^Custom/ }));

    expect(draft().preset).toBeNull();
    expect(draft().onboard_load).toBe(450);
  });
});

describe("Scenario setup through the API client", () => {
  beforeEach(() => useViewStore.setState({ activeView: "setup" }));
  afterEach(() => useViewStore.setState({ activeView: "station" }));

  it("opens and closes How it works without changing playback or draft settings", () => {
    usePlaybackStore.setState({ currentTime_s: 180, isPlaying: true });
    useRunSettingsStore.setState({
      draft: { ...DEFAULT_RUN_SETTINGS, max_hold_time: 45 },
    });
    render(<App runLoader={null} scenarioRunner={runner} />);

    fireEvent.click(screen.getByRole("button", { name: "How it works" }));
    expect(screen.getByRole("heading", { name: "How it works" })).toBeDefined();
    expect(screen.getByText(/hold limits are illustrative/i)).toBeDefined();

    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("heading", { name: "How it works" })).toBeNull();
    expect(usePlaybackStore.getState().currentTime_s).toBe(180);
    expect(usePlaybackStore.getState().isPlaying).toBe(true);
    expect(draft().max_hold_time).toBe(45);

    fireEvent.click(screen.getByRole("button", { name: "How it works" }));
    fireEvent.keyDown(document, { key: "Escape" });

    expect(screen.queryByRole("dialog", { name: "How it works" })).toBeNull();
    expect(usePlaybackStore.getState().currentTime_s).toBe(180);
    expect(draft().max_hold_time).toBe(45);
  });

  it("loads the presets and sends the selected one with its values", async () => {
    const presetLoader = vi.fn(async () => [MORNING, SUNDAY]);
    const scenarioRunner: ScenarioRunner = vi.fn(async () => parseStationViewData(stationViewData));
    render(<App runLoader={null} scenarioRunner={scenarioRunner} presetLoader={presetLoader} />);

    fireEvent.click(await screen.findByRole("radio", { name: /^Sunday morning/ }));
    fireEvent.click(runButton());

    await waitFor(() => expect(scenarioRunner).toHaveBeenCalledTimes(1));
    const [, settings] = vi.mocked(scenarioRunner).mock.calls[0];
    expect(settings).toMatchObject({
      preset: "sunday_morning", transfer_volume: 30, train_headway_s: 480,
      onboard_load: 120, walking_mean_s: 110, max_hold_time: 120,
    });
  });

  it("loads the presets once, so reopening Scenario setup shows them at once", async () => {
    const presetLoader = vi.fn(async () => [MORNING, SUNDAY]);
    render(<App runLoader={null} scenarioRunner={runner} presetLoader={presetLoader} />);
    await screen.findByRole("radio", { name: /^Sunday morning/ });

    act(() => useViewStore.setState({ activeView: "station" }));
    act(() => useViewStore.setState({ activeView: "setup" }));

    // Shown straight away, without waiting for a second request
    expect(screen.getByRole("radio", { name: /^Sunday morning/ })).toBeDefined();
    expect(presetLoader).toHaveBeenCalledTimes(1);
  });

  it("explains a failed preset load and keeps the other settings usable", async () => {
    const presetLoader = vi.fn(async () => {
      throw new Error("Could not load the time-of-day presets (HTTP 503).");
    });
    render(<App runLoader={null} scenarioRunner={runner} presetLoader={presetLoader} />);

    expect(await screen.findByText("Could not load the time-of-day presets (HTTP 503).")).toBeDefined();
    expect(screen.getByRole("group", { name: "Conditions" })).toBeDefined();
  });
});
