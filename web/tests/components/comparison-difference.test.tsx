// AI contribution: 50% or more AI-generated
// @vitest-environment jsdom
// Difference between holding and no holding above each Compare chart (US-6.2, #278)
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { AveragedDifference, RunDifference } from "../../src/components/comparison-difference";
import type { PairedComparison, PairedDifference } from "../../src/lib/paired-comparison";
import type { PassengerOutcome } from "../../src/types/station-view";

afterEach(cleanup);

const panel = () => screen.getByRole("region", { name: "Difference in time to depart" });
// Each number with the name beside it, in reading order
const numbers = () => Array.from(panel().querySelectorAll("dl > div"))
  .map((row) => [row.querySelector("dt")?.textContent, row.querySelector("dd")?.textContent]);
const CONCLUSIONS = /faster|slower|no clear difference|no difference/i;

// One passenger who got off at 0 s; a null departure is still waiting at run end
const passenger = (passenger_id: string, departure_s: number | null): PassengerOutcome => ({
  passenger_id, connection_id: "c", alighting_s: 0, platform_arrival_s: null, missed_train_ids: [],
  boarded_train_id: null, boarding_s: null, departure_s, transfer_time_s: null, delay_s: null, status: "made",
});

describe("RunDifference", () => {
  const renderRun = (holding: PassengerOutcome[], noHolding: PassengerOutcome[]) => render(
    <RunDifference holdingStrategy="headway_regulation" holding={holding} noHolding={noHolding} duration_s={900} />);

  it("names each strategy beside its own average and signs the gap", () => {
    // Holding (160 + 160) / 2 = 160 s, no holding (100 + 340) / 2 = 220 s, so -60 s
    renderRun([passenger("a", 160), passenger("b", 160)], [passenger("a", 100), passenger("b", 340)]);

    expect(numbers()).toStrictEqual([
      ["No holding", "220.0 s"],
      ["Holding (Headway regulation)", "160.0 s"],
      ["Holding minus no holding", "−60.0 s"],
    ]);
  });

  it("draws no conclusion from a single run", () => {
    renderRun([passenger("a", 100)], [passenger("a", 700)]);

    expect(panel().textContent).toContain("One run only, so it may be luck.");
    expect(panel().textContent).not.toMatch(CONCLUSIONS);
  });

  it("says how many passengers it covers and how many it leaves out", () => {
    renderRun(
      [passenger("a", 100), passenger("b", 100), passenger("waiting", null)],
      [passenger("a", 100), passenger("b", 100), passenger("waiting", null),
        passenger("other", 50), passenger("another", 50)]);

    expect(panel().textContent).toMatch(/Passengers compared: 2\. Left out \(.*\): 3\./);
  });

  it("uses the run's length for someone still waiting in one run", () => {
    renderRun([passenger("a", 100)], [passenger("a", null)]);

    expect(numbers()[2]).toStrictEqual(["Holding minus no holding", "−800.0 s"]);
  });

  it("shows no numbers when nobody can be compared", () => {
    // One passenger in each run, but not the same one
    renderRun([passenger("a", 100)], [passenger("b", 100)]);

    expect(numbers()).toStrictEqual([]);
    expect(panel().textContent).toContain("No passengers to compare");
    expect(panel().textContent).toContain("Nobody was in both runs and left in at least one of them.");
  });
});

describe("AveragedDifference", () => {
  const DIFFERENCE: PairedDifference = {
    holding_mean_s: 200, no_holding_mean_s: 240, difference_s: -40, range_s: [-55, -25], runs_used: 3,
  };
  // 4 runs at 90%, so a hard-coded 10 or 95% cannot pass
  const renderAveraged = (difference: PairedDifference | null) => {
    const comparison: PairedComparison = {
      holdingStrategy: "adaptive", replications: 4, confidenceLevel: 0.9, holding: [], noHolding: [], difference,
    };
    return render(<AveragedDifference comparison={comparison} />);
  };

  it("shows the conclusion, both averages, the gap and its confidence range", () => {
    renderAveraged(DIFFERENCE);

    expect(screen.getByText("Faster with holding")).toBeDefined();
    expect(numbers()).toStrictEqual([
      ["No holding", "240.0 s"], ["Holding (Adaptive)", "200.0 s"], ["Holding minus no holding", "−40.0 s"],
      ["90% confidence range", "−55.0 s to −25.0 s"],
    ]);
  });

  it("says how many of the runs had passengers", () => {
    renderAveraged(DIFFERENCE);

    expect(panel().textContent).toContain("From 3 of 4 runs.");
  });

  it("still shows the numbers when they are not a clear difference", () => {
    renderAveraged({ ...DIFFERENCE, holding_mean_s: 245, difference_s: 5, range_s: [-2, 12] });

    expect(screen.getByText("No clear difference")).toBeDefined();
    expect(numbers()[2]).toStrictEqual(["Holding minus no holding", "+5.0 s"]);
    expect(numbers()[3][1]).toBe("−2.0 s to +12.0 s");
  });

  it("leaves the range out when one run cannot give one", () => {
    renderAveraged({ ...DIFFERENCE, range_s: null, runs_used: 1 });

    expect(screen.getByText("Too few runs to tell")).toBeDefined();
    expect(numbers()).toHaveLength(3);
  });

  it("shows no numbers when no run had a passenger", () => {
    renderAveraged(null);

    expect(screen.getByText("No passengers to compare")).toBeDefined();
    expect(numbers()).toStrictEqual([]);
    expect(panel().textContent).toContain("From 0 of 4 runs.");
  });

  it("gives a value that rounds to zero no sign", () => {
    renderAveraged({ ...DIFFERENCE, holding_mean_s: 239.96, difference_s: -0.04, range_s: [-0.06, 0.04] });

    expect(numbers()[2][1]).toBe("0.0 s");
    expect(numbers()[3][1]).toBe("−0.1 s to 0.0 s");
  });
});
