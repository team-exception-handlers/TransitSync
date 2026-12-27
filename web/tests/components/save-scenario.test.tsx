// AI contribution: 50% or more AI-generated
// @vitest-environment jsdom
/** Save button and name field (#468): saves the draft, asks before replacing. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { SaveScenario } from "../../src/components/save-scenario";
import { DEFAULT_RUN_SETTINGS } from "../../src/lib/run-settings";
import { useRunSettingsStore } from "../../src/store/use-run-settings-store";
import { useSavedScenariosStore } from "../../src/store/use-saved-scenarios-store";

const nameField = () => screen.getByRole("textbox", { name: "Scenario name" });
const saveButton = () => screen.getByRole("button", { name: "Save" }) as HTMLButtonElement;
const saved = () => useSavedScenariosStore.getState().scenarios;

function typeAndSave(name: string) {
  fireEvent.change(nameField(), { target: { value: name } });
  fireEvent.click(saveButton());
}

describe("SaveScenario", () => {
  beforeEach(() => {
    localStorage.clear();
    useSavedScenariosStore.setState({ scenarios: {} });
    useRunSettingsStore.setState({ draft: DEFAULT_RUN_SETTINGS, applied: {} });
  });
  afterEach(cleanup);

  it("saves the current draft under the typed name", () => {
    useRunSettingsStore.getState().update({ strategy: "headway_regulation" });
    render(<SaveScenario />);

    typeAndSave("Morning test");

    expect(saved()["Morning test"].settings.strategy).toBe("headway_regulation");
    expect(screen.getByRole("status").textContent).toBe('Saved "Morning test".');
  });

  it("keeps Save disabled until a name is typed", () => {
    render(<SaveScenario />);
    expect(saveButton().disabled).toBe(true);

    fireEvent.change(nameField(), { target: { value: "   " } });
    expect(saveButton().disabled).toBe(true);
  });

  it("does not ask when the name is new", () => {
    const confirmReplace = vi.fn(() => true);
    render(<SaveScenario confirmReplace={confirmReplace} />);

    typeAndSave("New");

    expect(confirmReplace).not.toHaveBeenCalled();
  });

  it.each(["constructor", "toString", "valueOf"])(
    "does not treat %j as already saved when nothing is",
    (name) => {
      const confirmReplace = vi.fn(() => false);
      render(<SaveScenario confirmReplace={confirmReplace} />);
      typeAndSave(name);

      expect(confirmReplace).not.toHaveBeenCalled();
      expect(Object.keys(saved())).toStrictEqual([name]);
      expect(screen.getByRole("status").textContent).toBe(`Saved "${name}".`);
    },
  );

  it("replaces a scenario with the same name after the user confirms", () => {
    useSavedScenariosStore.getState().save("Peak", DEFAULT_RUN_SETTINGS);
    useRunSettingsStore.getState().update({ max_hold_time: 60 });
    const confirmReplace = vi.fn(() => true);
    render(<SaveScenario confirmReplace={confirmReplace} />);

    typeAndSave("Peak");

    expect(confirmReplace).toHaveBeenCalledWith("Peak");
    expect(saved().Peak.settings.max_hold_time).toBe(60);
  });

  it("keeps the old scenario when the user cancels the replacement", () => {
    useSavedScenariosStore.getState().save("Peak", DEFAULT_RUN_SETTINGS);
    useRunSettingsStore.getState().update({ max_hold_time: 60 });
    render(<SaveScenario confirmReplace={() => false} />);

    typeAndSave(" Peak ");

    expect(saved().Peak.settings.max_hold_time).toBe(300);
    expect(screen.getByRole("status").textContent).toBe('"Peak" was not replaced.');
  });
});
