// AI contribution: 50% or more AI-generated
// What the averaged runs let the Compare screen conclude (US-6.2, #278)
import { describe, expect, it } from "vitest";

import { differenceConclusion } from "../../src/lib/difference-summary";
import type { ConfidenceRange } from "../../src/lib/paired-comparison";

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
