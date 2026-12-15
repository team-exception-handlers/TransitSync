// AI contribution: 50% or more AI-generated
// Difference between holding and no holding on each Compare tab (US-6.2, #278)
import { describe, expect, it } from "vitest";

import { differenceConclusion, singleRunDifference } from "../../src/lib/difference-summary";
import type { ConfidenceRange } from "../../src/lib/paired-comparison";
import type { PassengerOutcome } from "../../src/types/station-view";

const RUN_END_S = 1000;

// One passenger; a null departure is still waiting at run end
const passenger = (
  passenger_id: string, alighting_s: number, departure_s: number | null, delay_s: number | null = 0,
): PassengerOutcome => ({
  passenger_id, connection_id: "mcgill-rem-green", alighting_s, platform_arrival_s: null,
  missed_train_ids: [], boarded_train_id: null, boarding_s: null, departure_s,
  transfer_time_s: null, delay_s, status: departure_s === null ? "pending" : "made",
});

describe("singleRunDifference", () => {
  it("counts the time passengers spend on a held train", () => {
    // A 60 s hold. Ana catches the train either way: 160 s against 100 s. Ben only
    // catches it held: 160 s against 340 s. Means 160 and 220 s, so -60 s.
    // Transfer delay gives Ana 0 s both ways, and would say -120 s
    const holding = [passenger("ana", 100, 260, 0), passenger("ben", 100, 260, 0)];
    const noHolding = [passenger("ana", 100, 200, 0), passenger("ben", 100, 440, 240)];

    expect(singleRunDifference(holding, noHolding, RUN_END_S)).toStrictEqual({
      holding_mean_s: 160, no_holding_mean_s: 220, difference_s: -60, passengers: 2, left_out: 0,
    });
  });

  it("is positive when holding made passengers leave later", () => {
    const result = singleRunDifference(
      [passenger("a", 0, 150)], [passenger("a", 0, 120)], RUN_END_S);

    expect(result?.difference_s).toBe(30);
  });

  it("starts both times at the no-holding arrival, so a held feeder counts against holding", () => {
    // Their feeder was held 50 s, but they left on the same train: no change
    const result = singleRunDifference(
      [passenger("a", 150, 300)], [passenger("a", 100, 300)], RUN_END_S);

    expect(result).toMatchObject({ holding_mean_s: 200, no_holding_mean_s: 200, difference_s: 0 });
  });

  it.each([
    // 400 - 1000 = -600 s, and the other way round
    ["without holding", 400, null, -600],
    ["with holding", null, 400, 600],
  ])("uses the run end for someone still waiting %s", (_case, held_s, base_s, difference_s) => {
    const result = singleRunDifference(
      [passenger("a", 0, held_s)], [passenger("a", 0, base_s)], RUN_END_S);

    expect(result).toMatchObject({ difference_s, passengers: 1, left_out: 0 });
  });

  it("matches passengers by ID, whatever order the runs list them in", () => {
    // a is 110 - 140 = -30 s. Matched by position, b's arrival would be used for a
    const result = singleRunDifference(
      [passenger("a", 0, 110), passenger("b", 50, null)],
      [passenger("b", 50, null), passenger("a", 0, 140)], RUN_END_S);

    expect(result).toMatchObject({ holding_mean_s: 110, difference_s: -30, passengers: 1 });
  });

  it("leaves out passengers missing from a run or still waiting in both", () => {
    const result = singleRunDifference(
      [passenger("a", 0, 100), passenger("only-holding", 0, 900), passenger("waiting", 0, null)],
      [passenger("a", 0, 100), passenger("only-no-holding", 0, 900), passenger("waiting", 0, null)],
      RUN_END_S);

    expect(result).toMatchObject({ difference_s: 0, passengers: 1, left_out: 3 });
  });

  it.each([
    ["both runs are empty", [], []],
    ["no passenger is in both runs", [passenger("a", 0, 5)], [passenger("b", 0, 5)]],
    ["everyone is still waiting in both runs", [passenger("a", 0, null)], [passenger("a", 0, null)]],
  ])("gives nothing when %s", (_case, holding, noHolding) => {
    expect(singleRunDifference(holding, noHolding, RUN_END_S)).toBeNull();
  });
});

describe("differenceConclusion", () => {
  it.each<[conclusion: string, range: ConfidenceRange | null]>([
    ["Faster with holding", [-9, -1]],
    ["Slower with holding", [1, 9]],
    ["No clear difference", [-6, 4]],
    // Zero at either end is still inside the range
    ["No clear difference", [-10, 0]],
    ["No clear difference", [0, 10]],
    ["No difference in any run", [0, 0]],
    ["Too few runs to tell", null],
  ])("says %s for a range of %j", (conclusion, range_s) => {
    const difference_s = range_s === null ? -50 : (range_s[0] + range_s[1]) / 2;

    expect(differenceConclusion({
      holding_mean_s: 200 + difference_s, no_holding_mean_s: 200, difference_s, range_s, runs_used: 4,
    })).toBe(conclusion);
  });

  it("says there was nobody to compare when there is no difference at all", () => {
    expect(differenceConclusion(null)).toBe("No passengers to compare");
  });
});
