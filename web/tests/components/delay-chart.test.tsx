// AI contribution: 50% or more AI-generated
// @vitest-environment jsdom
/**
 * Time-axis labels of the station view's delay chart (US-6.4): they fall on
 * whole 5-minute marks like the comparison chart's, so none reads a
 * rounded-down minute such as "66m".
 */
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DelayChart } from "../../src/components/delay-chart";
import { stationViewData } from "../../src/data/station-view-data";
import { usePlaybackStore } from "../../src/store/use-playback-store";
import { SizedResizeObserver } from "../fixtures/sized-resize-observer";

// One bucket per 5 minutes over `end_s` seconds, each with 30 s of delay
function runOf(end_s: number) {
  const buckets = Array.from({ length: Math.ceil(end_s / 300) }, (_, index) => ({
    start_s: index * 300, end_s: Math.min((index + 1) * 300, end_s),
    average_passenger_delay_s: 30, passenger_count: 1,
  }));
  return { ...stationViewData, time_series: { start_s: 0, end_s, bucket_s: 300, buckets, hold_events: [] } };
}

// Render the chart for a run and return its time-axis labels, left to right
function timeLabels(end_s: number): (string | null)[] {
  usePlaybackStore.setState({ data: runOf(end_s) });
  let container!: HTMLElement;
  act(() => {
    ({ container } = render(<DelayChart />));
  });
  return Array.from(container.querySelectorAll(
    ".recharts-xAxis-tick-labels .recharts-cartesian-axis-tick-value",
  )).map((tick) => tick.textContent);
}

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", SizedResizeObserver);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  usePlaybackStore.setState({ data: null });
});

describe("DelayChart time axis", () => {
  it("labels a 15-minute run every 5 minutes", () => {
    // Recharts' own ticks for 0 to 900 s read 0m, 4m, 8m, 12m, 15m
    expect(timeLabels(900)).toStrictEqual(["0m", "5m", "10m", "15m"]);
  });

  it("labels a 2-hour run every 20 minutes", () => {
    // 7200 s = 24 buckets, 4 per label. Recharts' own ticks read 33m and 66m
    expect(timeLabels(7200)).toStrictEqual(["0m", "20m", "40m", "60m", "80m", "100m", "120m"]);
  });
});
