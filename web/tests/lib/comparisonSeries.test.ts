// AI contribution: 50% or more AI-generated
/**
 * Unit tests for the holding versus no-holding delay series (US-6.2, #275).
 * Expected averages are worked out by hand from the outcomes in each case.
 */
import { describe, expect, it } from "vitest";

import { comparisonSeries } from "../../src/lib/comparisonSeries";
import type { PassengerOutcome } from "../../src/types/stationView";

// Build an outcome; tests set the fields the series depends on, the rest stay empty.
function outcome(
  passenger_id: string,
  alighting_s: number,
  status: PassengerOutcome["status"],
  delay_s: number | null,
): PassengerOutcome {
  return {
    passenger_id,
    connection_id: "mcgill-rem-green",
    alighting_s,
    platform_arrival_s: null,
    missed_train_ids: [],
    boarded_train_id: null,
    boarding_s: null,
    departure_s: null,
    transfer_time_s: null,
    delay_s,
    status,
  };
}

// Sum one side's passenger counts over every bucket.
function totalCount(points: ReturnType<typeof comparisonSeries>, side: "holding" | "no_holding"): number {
  return points.reduce((sum, point) => sum + point[`${side}_count`], 0);
}

describe("comparisonSeries", () => {
  it("averages each strategy's delays per 5-minute bucket and leaves empty buckets null", () => {
    // Holding: bucket 0 = (0 + 60) / 2 = 30; bucket 1 = 120; bucket 2 has nobody
    const holding = [
      outcome("a", 10, "made", 0), outcome("b", 290, "made", 60), outcome("c", 400, "made", 120),
    ];
    // No holding: bucket 0 = 90; bucket 1 has nobody; bucket 2 = (200 + 100) / 2 = 150
    const noHolding = [
      outcome("a", 10, "made", 90), outcome("c", 620, "made", 200), outcome("d", 899.9, "made", 100),
    ];

    const points = comparisonSeries(holding, noHolding, 900);

    expect(points).toStrictEqual([
      { time_s: 0, end_s: 300, holding_delay_s: 30, holding_count: 2, no_holding_delay_s: 90, no_holding_count: 1 },
      { time_s: 300, end_s: 600, holding_delay_s: 120, holding_count: 1, no_holding_delay_s: null, no_holding_count: 0 },
      { time_s: 600, end_s: 900, holding_delay_s: null, holding_count: 0, no_holding_delay_s: 150, no_holding_count: 2 },
    ]);
  });

  it("starts the next bucket at exactly 300 s", () => {
    // 299.9 s is the end of bucket 0; 300 s is the start of bucket 1
    const points = comparisonSeries(
      [outcome("a", 299.9, "made", 10), outcome("b", 300, "made", 50)], [], 600,
    );

    expect(points.map((point) => point.holding_delay_s)).toStrictEqual([10, 50]);
  });

  it("leaves out passengers still waiting at run end", () => {
    // The pending passenger has no final delay, so bucket 0 = 40 from "a" alone
    const points = comparisonSeries(
      [outcome("a", 100, "made", 40), outcome("b", 200, "pending", null)], [], 300,
    );

    expect(points[0]).toMatchObject({ holding_delay_s: 40, holding_count: 1 });
  });

  it("counts the full delay of a passenger who missed and caught a later train", () => {
    // Same passenger: holding lets them make it (0 s); without holding they miss
    // and leave 420 s after the train they should have caught
    const points = comparisonSeries(
      [outcome("a", 100, "made", 0)], [outcome("a", 100, "missed", 420)], 300,
    );

    expect(points[0]).toMatchObject({
      holding_delay_s: 0, holding_count: 1, no_holding_delay_s: 420, no_holding_count: 1,
    });
  });

  it("leaves out a passenger who missed and is still waiting at run end", () => {
    // No later train left with them, so their delay is unknown (null) and skipped
    const points = comparisonSeries([], [outcome("a", 800, "missed", null)], 900);

    expect(points.at(-1)).toMatchObject({ no_holding_delay_s: null, no_holding_count: 0 });
  });

  it("gives both series the same bucket times even when one run is empty", () => {
    const points = comparisonSeries([outcome("a", 100, "made", 40)], [], 600);

    expect(points.map((point) => [point.time_s, point.end_s])).toStrictEqual([[0, 300], [300, 600]]);
    expect(points.map((point) => point.no_holding_delay_s)).toStrictEqual([null, null]);
  });

  it("shortens the last bucket when the run is not a multiple of five minutes", () => {
    // 700 s gives buckets [0, 300), [300, 600) and a 100 s bucket [600, 700]
    const points = comparisonSeries([outcome("a", 700, "made", 30)], [], 700);

    expect(points.at(-1)).toMatchObject({ time_s: 600, end_s: 700, holding_delay_s: 30, holding_count: 1 });
  });

  it("puts a passenger alighting exactly at run end in the last bucket", () => {
    // 900 s / 300 s = bucket 3, one past the last bucket (2), so it must be capped
    const points = comparisonSeries(
      [outcome("a", 900, "made", 45)], [outcome("b", 900, "missed", 15)], 900,
    );

    expect(points.at(-1)).toMatchObject({
      time_s: 600, holding_delay_s: 45, holding_count: 1, no_holding_delay_s: 15, no_holding_count: 1,
    });
  });

  it("ignores alighting times outside the run", () => {
    const points = comparisonSeries(
      [outcome("early", -1, "made", 50), outcome("late", 301, "made", 50)], [], 300,
    );

    expect(points).toStrictEqual([
      { time_s: 0, end_s: 300, holding_delay_s: null, holding_count: 0, no_holding_delay_s: null, no_holding_count: 0 },
    ]);
  });

  it("returns no points for a run without a positive duration", () => {
    // A negative or NaN length would make the bucket arrays throw a RangeError
    for (const duration_s of [0, -600, Number.NaN]) {
      expect(comparisonSeries([outcome("a", 0, "made", 10)], [], duration_s)).toStrictEqual([]);
    }
  });

  it("counts every passenger with a known delay inside the run exactly once", () => {
    // 6 outcomes: 1 pending, 1 missed and still waiting, 1 after run end -> 3 counted
    const holding = [
      outcome("a", 0, "made", 0), outcome("b", 450, "missed", 300), outcome("c", 900, "made", 5),
      outcome("d", 100, "pending", null), outcome("e", 200, "missed", null), outcome("f", 950, "made", 5),
    ];

    expect(totalCount(comparisonSeries(holding, [], 900), "holding")).toBe(3);
  });

  it("gives the same points whatever order the passengers are listed in", () => {
    // Whole-second delays keep every sum exact, so reordering cannot change a value
    const holding = [
      outcome("a", 10, "made", 0), outcome("b", 290, "missed", 120),
      outcome("c", 400, "made", 30), outcome("d", 800, "missed", 240),
    ];
    const noHolding = [outcome("a", 10, "missed", 300), outcome("c", 400, "made", 60)];

    expect(comparisonSeries([...holding].reverse(), [...noHolding].reverse(), 900))
      .toStrictEqual(comparisonSeries(holding, noHolding, 900));
  });
});
