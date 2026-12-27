// AI contribution: 50% or more AI-generated
/** Validation of the comparison's US-12.1 summary (#480) and its ranges (#476). */
import { describe, expect, it } from "vitest";
import { parseSimulationSummary, parseSummaryRanges, passengerMinutes } from "../../src/lib/simulation-summary";
import { MCGILL_SUMMARY, NO_HOLD_SUMMARY } from "../fixtures/simulation-summary";

describe("parseSimulationSummary", () => {
  it("accepts a summary with holds and one without", () => {
    expect(parseSimulationSummary(MCGILL_SUMMARY)).toEqual(MCGILL_SUMMARY);
    expect(parseSimulationSummary(NO_HOLD_SUMMARY)).toEqual(NO_HOLD_SUMMARY);
  });

  it("accepts an unrecorded time lost", () => {
    expect(parseSimulationSummary({ ...MCGILL_SUMMARY, time_lost_s: null }).time_lost_s).toBeNull();
  });

  it.each([
    ["a gain that is not holding minus no holding", { connections_gained: 76 }],
    ["a fractional count", { connected_by_hold: 80.5 }],
    ["negative time saved", { time_saved_s: -1 }],
    ["hold lengths without holds", { holds: { count: 0, typical_s: 15, longest_s: 45 } }],
    ["holds without lengths", { holds: { count: 4, typical_s: null, longest_s: null } }],
    ["a typical hold longer than the longest", { holds: { count: 4, typical_s: 50, longest_s: 45 } }],
  ])("rejects %s", (_, change) => {
    expect(() => parseSimulationSummary({ ...MCGILL_SUMMARY, ...change }))
      .toThrow("Invalid comparison summary");
  });

  it("rejects a missing summary body", () => {
    expect(() => parseSimulationSummary(null)).toThrow("Invalid comparison summary");
  });
});

it("rounds passenger-seconds to whole passenger-minutes", () => {
  // 10,350 s / 60 = 172.5, rounded to 173
  expect(passengerMinutes(10350)).toBe("173 passenger-minutes");
  expect(passengerMinutes(0)).toBe("0 passenger-minutes");
});

describe("parseSummaryRanges (#476)", () => {
  const range = (mean: number | null, interval: unknown, used = 3) =>
    ({ mean, confidence_interval: interval, replications_used: used });
  const ranges = (gained: unknown) =>
    ({ connections_gained: gained, time_saved_s: range(600, [0, 1800]), time_lost_s: range(null, null, 0) });

  it("reads three ranges and leaves an older API's missing ranges undefined", () => {
    expect(parseSummaryRanges(ranges(range(3, [-2, 8])))?.connections_gained.confidence_interval)
      .toStrictEqual([-2, 8]);
    // One run gives a mean but no interval
    expect(parseSummaryRanges(ranges(range(3, null, 1)))?.connections_gained.mean).toBe(3);
    expect(parseSummaryRanges(undefined)).toBeUndefined();
  });

  it.each([
    ["a mean outside its interval", range(9, [-2, 8])],
    ["ends in the wrong order", range(3, [8, -2])],
    ["a mean with no runs", range(3, null, 0)],
    ["no mean with runs", range(null, null, 2)],
    ["a missing range", undefined],
  ])("refuses %s", (_, gained) => {
    expect(() => parseSummaryRanges(ranges(gained))).toThrow("Invalid summary ranges");
  });
});
