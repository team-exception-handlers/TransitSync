// AI contribution: 50% or more AI-generated
// @vitest-environment jsdom
/** Saved scenarios (#468) are kept in localStorage under a trimmed name. */
import { beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_RUN_SETTINGS } from "../../src/lib/run-settings";
import {
  SAVED_SCENARIOS_KEY,
  sortedScenarios,
  useSavedScenariosStore,
} from "../../src/store/use-saved-scenarios-store";

const store = () => useSavedScenariosStore.getState();
const stored = () => JSON.parse(localStorage.getItem(SAVED_SCENARIOS_KEY) ?? "null");

describe("useSavedScenariosStore", () => {
  beforeEach(() => {
    localStorage.clear();
    useSavedScenariosStore.setState({ scenarios: {} });
  });

  it("saves a copy of the settings under the trimmed name", () => {
    const settings = { ...DEFAULT_RUN_SETTINGS, strategy: "adaptive" as const };

    expect(store().save("  Peak  ", settings)).toBe(true);
    settings.max_hold_time = 5;

    expect(Object.keys(store().scenarios)).toStrictEqual(["Peak"]);
    expect(store().scenarios.Peak.settings.strategy).toBe("adaptive");
    expect(store().scenarios.Peak.settings.max_hold_time).toBe(300);
  });

  it("writes the scenarios to localStorage", () => {
    store().save("Peak", DEFAULT_RUN_SETTINGS);

    expect(stored().state.scenarios.Peak.settings).toStrictEqual(DEFAULT_RUN_SETTINGS);
    expect(stored().state).not.toHaveProperty("save");
  });

  it("reads saved scenarios back after a reload", async () => {
    store().save("Peak", { ...DEFAULT_RUN_SETTINGS, max_hold_time: 60 });
    const raw = localStorage.getItem(SAVED_SCENARIOS_KEY)!;
    useSavedScenariosStore.setState({ scenarios: {} });
    localStorage.setItem(SAVED_SCENARIOS_KEY, raw);

    await useSavedScenariosStore.persist.rehydrate();

    expect(store().scenarios.Peak.settings.max_hold_time).toBe(60);
  });

  it("replaces a scenario saved under the same name", () => {
    store().save("Peak", DEFAULT_RUN_SETTINGS);
    store().save("Peak ", { ...DEFAULT_RUN_SETTINGS, max_hold_time: 60 });

    expect(Object.keys(store().scenarios)).toHaveLength(1);
    expect(store().scenarios.Peak.settings.max_hold_time).toBe(60);
  });

  it.each(["", "   "])("refuses a blank name (%j)", (name) => {
    expect(store().save(name, DEFAULT_RUN_SETTINGS)).toBe(false);
    expect(store().scenarios).toStrictEqual({});
  });
});

describe("useSavedScenariosStore remove (#469)", () => {
  beforeEach(() => {
    localStorage.clear();
    useSavedScenariosStore.setState({ scenarios: {} });
  });

  it("deletes a scenario and the stored copy", () => {
    store().save("Peak", DEFAULT_RUN_SETTINGS);
    store().save("Quiet", DEFAULT_RUN_SETTINGS);

    store().remove(" Peak ");

    expect(Object.keys(store().scenarios)).toStrictEqual(["Quiet"]);
    expect(Object.keys(stored().state.scenarios)).toStrictEqual(["Quiet"]);
  });

  it("does nothing for a name that is not saved", () => {
    store().save("Peak", DEFAULT_RUN_SETTINGS);
    const before = store().scenarios;

    store().remove("Missing");

    expect(store().scenarios).toBe(before);
  });

  it.each(["constructor", "toString", "valueOf"])(
    "leaves the scenarios untouched for the inherited name %j",
    (name) => {
      store().save("Peak", DEFAULT_RUN_SETTINGS);
      const before = store().scenarios;

      store().remove(name);

      expect(store().scenarios).toBe(before);
    },
  );

  it("sorts scenarios by name", () => {
    store().save("b", DEFAULT_RUN_SETTINGS);
    store().save("A", DEFAULT_RUN_SETTINGS);
    store().save("c", DEFAULT_RUN_SETTINGS);

    expect(sortedScenarios(store().scenarios).map((s) => s.name)).toStrictEqual(["A", "b", "c"]);
  });
});
