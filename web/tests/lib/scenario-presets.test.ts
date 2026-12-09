// AI contribution: 50% or more AI-generated
/**
 * Time-of-day presets (#261, #263): the API list is validated before use and
 * a preset turns into exactly the draft change its values describe.
 */
import { describe, expect, it, vi } from "vitest";
import {
  createPresetLoader,
  parseScenarioPresets,
  presetDurationLabel,
  presetPatch,
  presetStartLabel,
  scenarioExamples,
} from "../../src/lib/scenario-presets";
import { AFTERNOON, MORNING } from "./preset-fixtures";

describe("scenarioExamples", () => {
  it("derives example condition values from the loaded server presets", () => {
    const examples = scenarioExamples([MORNING, AFTERNOON]);
    const updatedAfternoon = {
      ...AFTERNOON,
      conditions: { ...AFTERNOON.conditions, transfer_volume: 110, onboard_load: 550 },
    };
    const updatedExamples = scenarioExamples([MORNING, updatedAfternoon]);
    expect(examples.map((example) => example.name)).toStrictEqual([
      "normal_morning", "bad_day", "busy_peak",
    ]);
    for (const example of examples) {
      expect(example.description.length).toBeGreaterThan(10);
      expect(example.patch.transfer_volume).toBeGreaterThan(0);
      expect(example.patch.onboard_load).toBeGreaterThan(0);
      expect(example.patch.max_hold_time).toBeGreaterThan(0);
    }
    expect(examples[0].patch.transfer_volume).toBe(MORNING.conditions.transfer_volume);
    expect(updatedExamples[2].patch.transfer_volume).toBe(110);
    expect(updatedExamples[2].patch.onboard_load).toBe(550);
  });

  it("omits examples whose required preset was not returned by the API", () => {
    const examples = scenarioExamples([MORNING]);

    expect(examples.map((example) => example.name)).toStrictEqual(["normal_morning", "bad_day"]);
    expect(scenarioExamples([])).toStrictEqual([]);
  });
});

describe("parseScenarioPresets", () => {
  it("accepts the API's list unchanged", () => {
    expect(parseScenarioPresets([MORNING])).toStrictEqual([MORNING]);
  });

  it.each([
    ["a non-list body", { presets: [] }],
    ["a missing label", [{ ...MORNING, label: "" }]],
    ["a text number", [{ ...MORNING, conditions: { ...MORNING.conditions, onboard_load: "450" } }]],
    ["a non-finite headway", [{ ...MORNING, conditions: { ...MORNING.conditions, train_headway_s: Infinity } }]],
  ])("rejects %s", (_case, payload) => {
    expect(() => parseScenarioPresets(payload)).toThrow("Invalid scenario preset list");
  });
});

describe("createPresetLoader", () => {
  it("reads /scenario/presets and returns the validated list", async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify([MORNING])));
    const presets = await createPresetLoader("http://api.test", fetchImpl)();

    expect(fetchImpl).toHaveBeenCalledWith("http://api.test/scenario/presets", expect.anything());
    expect(presets).toStrictEqual([MORNING]);
  });

  it("turns an HTTP failure into a sentence a user can read", async () => {
    const fetchImpl = vi.fn(async () => new Response("", { status: 503 }));

    await expect(createPresetLoader("http://api.test", fetchImpl)())
      .rejects.toThrow("Could not load the time-of-day presets (HTTP 503).");
  });
});

describe("presetPatch", () => {
  it("copies the name and all five values into the draft", () => {
    expect(presetPatch(MORNING)).toStrictEqual({
      preset: "weekday_morning",
      transfer_volume: 80,
      train_headway_s: null,
      onboard_load: 450,
      walking_mean_s: 130,
      max_hold_time: 60,
    });
  });

  it("keeps a preset's custom headway and treats a missing one as the timetable", () => {
    const custom = { ...MORNING, conditions: { ...MORNING.conditions, train_headway_s: 360 } };
    const missing = { ...MORNING, conditions: { ...MORNING.conditions, train_headway_s: undefined } };

    expect(presetPatch(custom).train_headway_s).toBe(360);
    expect(presetPatch(missing).train_headway_s).toBeNull();
  });

  it("labels the start without seconds", () => {
    expect(presetStartLabel(MORNING)).toBe("07:00");
  });
});

describe("presetDurationLabel", () => {
  // Hand-picked: the usual hour, whole hours, and a window that is not one.
  it.each([
    [3600, "one hour"],
    [7200, "2 hours"],
    [5400, "90 min"],
  ])("describes %i s as %s", (duration_s, label) => {
    expect(presetDurationLabel({ ...MORNING, duration_s })).toBe(label);
  });

  it("rejects a preset list entry without a positive duration", () => {
    expect(() => parseScenarioPresets([{ ...MORNING, duration_s: 0 }])).toThrow();
    const withoutDuration = Object.fromEntries(
      Object.entries(MORNING).filter(([key]) => key !== "duration_s"));
    expect(() => parseScenarioPresets([withoutDuration])).toThrow();
  });
});
