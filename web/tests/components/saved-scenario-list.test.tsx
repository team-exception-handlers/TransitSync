// AI contribution: 50% or more AI-generated
// @vitest-environment jsdom
/** Saved scenario list (#469): list by name, load into the panel, delete. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { RunSettingsPanel } from "../../src/components/run-settings-panel";
import { SavedScenarioList } from "../../src/components/saved-scenario-list";
import { DEFAULT_RUN_SETTINGS } from "../../src/lib/run-settings";
import { useRunSettingsStore } from "../../src/store/useRunSettingsStore";
import { useSavedScenariosStore } from "../../src/store/useSavedScenariosStore";

const saved = () => useSavedScenariosStore.getState().scenarios;
const save = (name: string, patch = {}) =>
  useSavedScenariosStore.getState().save(name, { ...DEFAULT_RUN_SETTINGS, ...patch });

describe("SavedScenarioList", () => {
  beforeEach(() => {
    localStorage.clear();
    useSavedScenariosStore.setState({ scenarios: {} });
    useRunSettingsStore.setState({ draft: DEFAULT_RUN_SETTINGS, applied: {} });
  });
  afterEach(cleanup);

  it("says so when nothing is saved", () => {
    render(<SavedScenarioList onLoad={vi.fn()} />);

    expect(screen.getByText("No saved scenarios yet.")).toBeTruthy();
  });

  it("lists saved scenarios by name", () => {
    save("Peak");
    save("Bad day");
    render(<SavedScenarioList onLoad={vi.fn()} />);

    const names = within(screen.getByRole("list")).getAllByRole("listitem")
      .map((item) => item.querySelector(".saved-scenario-name")?.textContent);
    expect(names).toStrictEqual(["Bad day", "Peak"]);
  });

  it("passes the scenario's settings to onLoad", () => {
    save("Peak", { strategy: "adaptive", max_hold_time: 60 });
    const onLoad = vi.fn();
    render(<SavedScenarioList onLoad={onLoad} />);

    fireEvent.click(screen.getByRole("button", { name: "Load Peak" }));

    expect(onLoad).toHaveBeenCalledWith(saved().Peak.settings);
  });

  it("deletes a scenario after the user confirms", () => {
    save("Peak");
    save("Quiet");
    const confirmDelete = vi.fn(() => true);
    render(<SavedScenarioList onLoad={vi.fn()} confirmDelete={confirmDelete} />);

    fireEvent.click(screen.getByRole("button", { name: "Delete Peak" }));

    expect(confirmDelete).toHaveBeenCalledWith("Peak");
    expect(Object.keys(saved())).toStrictEqual(["Quiet"]);
    expect(screen.queryByRole("button", { name: "Load Peak" })).toBeNull();
  });

  it("keeps the scenario when the user cancels the delete", () => {
    save("Peak");
    render(<SavedScenarioList onLoad={vi.fn()} confirmDelete={() => false} />);

    fireEvent.click(screen.getByRole("button", { name: "Delete Peak" }));

    expect(Object.keys(saved())).toStrictEqual(["Peak"]);
  });

  it("loads a scenario into the run settings panel without running it", () => {
    save("Peak", { strategy: "headway_regulation", error_magnitude: 2 });
    const runner = vi.fn();
    render(<RunSettingsPanel runner={runner} />);

    fireEvent.click(screen.getByRole("button", { name: "Load Peak" }));

    const draft = useRunSettingsStore.getState().draft;
    expect(draft.strategy).toBe("headway_regulation");
    expect(draft.error_magnitude).toBe(2);
    expect(runner).not.toHaveBeenCalled();
  });

  it("normalises an out-of-range value from older saved data", () => {
    useSavedScenariosStore.setState({ scenarios: { Old: {
      name: "Old", savedAt: "2026-12-01T00:00:00.000Z",
      settings: { ...DEFAULT_RUN_SETTINGS, max_hold_time: 999, error_magnitude: -4 },
    } } });
    render(<RunSettingsPanel runner={null} />);

    fireEvent.click(screen.getByRole("button", { name: "Load Old" }));

    const draft = useRunSettingsStore.getState().draft;
    expect(draft.max_hold_time).toBe(300);
    expect(draft.error_magnitude).toBe(0);
  });
});
