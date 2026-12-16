// AI contribution: 50% or more AI-generated
// Which strategy Compare runs, from the user's pick and the last run (US-6.2, #277)
import { describe, expect, it } from "vitest";

import { comparedSettings, HOLDING_STRATEGIES } from "../../src/lib/compared-strategy";
import { buildRunRequest, DEFAULT_RUN_SETTINGS } from "../../src/lib/run-settings";
import type { StrategyName } from "../../src/types/run-settings";

const lastRunOf = (strategy: StrategyName) => ({ ...DEFAULT_RUN_SETTINGS, strategy });

describe("comparedSettings", () => {
  it.each<[picked: StrategyName | null, lastRun: StrategyName, compared: StrategyName]>([
    ["adaptive", "headway_regulation", "adaptive"],
    ["schedule_based", "no_control", "schedule_based"],
    [null, "headway_regulation", "headway_regulation"],
    [null, "no_control", "connection_protection"],
    [null, "rolling_horizon", "connection_protection"],
    // The cards never offer these two, but a pick of either must not start a run that fails
    ["rolling_horizon", "adaptive", "connection_protection"],
    ["no_control", "adaptive", "connection_protection"],
  ])("with pick %s after a %s run, compares %s", (picked, lastRun, compared) => {
    expect(comparedSettings(lastRunOf(lastRun), picked).strategy).toBe(compared);
  });

  it("changes only the strategy, so both sides keep the last run's conditions and seed", () => {
    const lastRun = {
      ...DEFAULT_RUN_SETTINGS, transfer_volume: 90, max_hold_time: 45, irregularity_threshold: 0.4,
      master_seed: 7, preset: "am_peak", run_length: "full_day" as const,
    };

    expect(comparedSettings(lastRun, "adaptive")).toStrictEqual({ ...lastRun, strategy: "adaptive" });
    expect(lastRun.strategy).toBe("no_control");
  });

  it("gives the default and an explicit Connection protection the same request", () => {
    const request = (picked: StrategyName | null) =>
      buildRunRequest("mcgill-rem-green", comparedSettings(DEFAULT_RUN_SETTINGS, picked));

    expect(request(null).strategy).toBe("connection_protection");
    expect(request("connection_protection")).toStrictEqual(request(null));
  });
});

it("offers every strategy except the No control baseline", () => {
  expect(HOLDING_STRATEGIES.map((option) => option.name)).toEqual([
    "schedule_based", "headway_regulation", "connection_protection", "rolling_horizon", "adaptive",
  ]);
});
