// AI contribution: 50% or more AI-generated
/** Unit tests for chart bucket conversion and clutter-reduction markers. */
import { describe, expect, it } from "vitest";
import {
  delayChartPoints,
  formatElapsedTime,
  holdEventMarkers,
  holdsForDelayBucket,
  timeAxisTicks,
} from "../../src/lib/delay-series";

describe("delayChartPoints", () => {
  it("maps 5-minute buckets to elapsed-axis points", () => {
    const points = delayChartPoints({
      start_s: 0,
      end_s: 600,
      bucket_s: 300,
      buckets: [
        { start_s: 0, end_s: 300, average_passenger_delay_s: 12.5, passenger_count: 4 },
        { start_s: 300, end_s: 600, average_passenger_delay_s: 20, passenger_count: 6 },
      ],
      hold_events: [],
    });

    expect(points.map((point) => [point.time_s, point.average_passenger_delay_s]))
      .toStrictEqual([[0, 12.5], [300, 20]]);
  });
});

describe("formatElapsedTime", () => {
  it("rounds fractional event times to whole elapsed seconds", () => {
    expect(formatElapsedTime(132.5)).toBe("2m 13s");
    expect(formatElapsedTime(59.8)).toBe("1m 0s");
  });
});

describe("holdEventMarkers", () => {
  it("removes near-duplicate markers and sorts by simulation time", () => {
    const markers = holdEventMarkers([
      { time_s: 300, train_id: "T2", station_id: "32", platform_id: "P", applied_s: 20 },
      { time_s: 310, train_id: "T3", station_id: "32", platform_id: "P", applied_s: 20 },
      { time_s: 100, train_id: "T1", station_id: "32", platform_id: "P", applied_s: 20 },
    ]);

    expect(markers.map((event) => event.time_s)).toStrictEqual([100, 300]);
  });
});

describe("holdsForDelayBucket", () => {
  it("includes holds at the bucket start and excludes the next bucket boundary", () => {
    const holds = [
      { time_s: 300, train_id: "T1", station_id: "32", platform_id: "P", applied_s: 20 },
      { time_s: 599, train_id: "T2", station_id: "32", platform_id: "P", applied_s: 30 },
      { time_s: 600, train_id: "T3", station_id: "32", platform_id: "P", applied_s: 40 },
    ];

    expect(holdsForDelayBucket(holds, 300, 600).map((event) => event.train_id))
      .toStrictEqual(["T1", "T2"]);
  });
});

describe("timeAxisTicks", () => {
  it("puts one label on every 5-minute edge of a short run", () => {
    // 900 s = 3 buckets; 3 / 6 rounds up to 1 bucket (300 s) per label
    expect(timeAxisTicks(0, 900, 300)).toStrictEqual([0, 300, 600, 900]);
  });

  it("widens the step on a long run so there are at most 6 gaps", () => {
    // 3600 s = 12 buckets; 12 / 6 = 2 buckets (600 s) per label, 6 gaps
    expect(timeAxisTicks(0, 3600, 300)).toStrictEqual([0, 600, 1200, 1800, 2400, 3000, 3600]);
    // 6000 s = 20 buckets; 20 / 6 = 3.33 rounds up to 4 (1200 s); 3 would need 7 gaps
    expect(timeAxisTicks(0, 6000, 300)).toStrictEqual([0, 1200, 2400, 3600, 4800, 6000]);
  });

  it("starts at the run start and leaves a run end between steps unlabelled", () => {
    // 100 s to 800 s: 700 s span, 300 s steps -> 100, 400, 700; 800 is not a whole step
    expect(timeAxisTicks(100, 800, 300)).toStrictEqual([100, 400, 700]);
  });

  it("gives only the start for an empty span or a bucket that is not positive", () => {
    // A zero step would make the label count divide by zero
    for (const [start_s, end_s, bucket_s] of [[0, 0, 300], [600, 0, 300], [0, 900, 0], [0, 900, Number.NaN]]) {
      expect(timeAxisTicks(start_s, end_s, bucket_s)).toStrictEqual([start_s]);
    }
  });
});
