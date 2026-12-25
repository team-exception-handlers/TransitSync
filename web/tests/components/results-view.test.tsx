// AI contribution: 50% or more AI-generated
// @vitest-environment jsdom
/** Results integration through the shared controls, cached results request and run changes. */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { startPlaybackClock } from "../../src/lib/playback-clock";
import { useConnectionDistributionStore } from "../../src/store/use-connection-distribution-store";
import { usePlaybackStore } from "../../src/store/use-playback-store";
import { useSensitivityStore } from "../../src/store/use-sensitivity-store";
import { ILLUSTRATIVE_LIMITS_TEXT } from "../../src/components/illustrative-limits-notice";
import { ResultsView } from "../../src/views/results-view";
import { JOURNEY_RUN, outcome } from "../fixtures/journey-run";
import { sensitivityResponse } from "../fixtures/sensitivity-response";
import { SizedResizeObserver } from "../fixtures/sized-resize-observer";

// A third passenger misses the same train and never boards. They count as
// affected and missed but contribute neither a transfer time nor a delay.
const run = {
  ...JOURNEY_RUN,
  passenger_outcomes: [
    { ...JOURNEY_RUN.passenger_outcomes![0], transfer_time_s: 100 },
    { ...JOURNEY_RUN.passenger_outcomes![1], transfer_time_s: 165 },
    outcome({ passenger_id: "p-003", status: "missed", alighting_s: 150, missed_train_ids: ["metro-001"] }),
  ],
};

const panel = () => within(screen.getByRole("region", { name: "Connection outcomes" }));
const values = () => panel().getAllByRole("definition").map((item) => item.textContent);
const seek = (time: number) => fireEvent.change(screen.getByRole("slider", { name: "Seek simulation time" }), {
  target: { value: String(time) },
});

beforeEach(() => {
  usePlaybackStore.getState().loadData(run);
  useConnectionDistributionStore.setState({ runId: null, data: null, error: null });
  useSensitivityStore.setState({ connectionId: null, data: null, error: null });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("shows the illustrative limits notice even before a run exists (#367)", () => {
  render(<ResultsView />);
  expect(screen.getByRole("note").textContent).toBe(ILLUSTRATIVE_LIMITS_TEXT);
});

it("shows only observed outcomes as playback advances and rewinds", () => {
  vi.useFakeTimers();
  const start = Date.now();
  vi.spyOn(performance, "now").mockImplementation(() => Date.now() - start);
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) =>
    setTimeout(() => callback(performance.now()), 16));
  vi.stubGlobal("cancelAnimationFrame", clearTimeout);
  const stop = startPlaybackClock();
  try {
    render(<ResultsView />);
    expect(panel().getAllByRole("term").map((item) => item.textContent)).toEqual([
      "Total passengers affected", "Successful connections", "Missed connections",
      "Average transfer time", "Average passenger delay",
    ]);
    expect(values()).toEqual(["0", "0", "0", "—", "—"]);
    seek(170);
    expect(values()).toEqual(["3", "0", "0", "1 min 40 s", "—"]);

    fireEvent.click(screen.getByRole("button", { name: "Play" }));
    act(() => vi.advanceTimersByTime(5010));
    expect(values()).toEqual(["3", "1", "2", "1 min 40 s", "0 s"]);
    fireEvent.click(screen.getByRole("button", { name: "Pause" }));

    seek(235);
    expect(values()).toEqual(["3", "1", "2", "2 min 13 s", "0 s"]);
    seek(250);
    expect(values()).toEqual(["3", "1", "2", "2 min 13 s", "38 s"]);
    fireEvent.click(screen.getByRole("button", { name: "Rewind 30 seconds" }));
    expect(values()).toEqual(["3", "1", "2", "1 min 40 s", "0 s"]);
  } finally {
    stop();
  }
});

it("uses the selected run's final metrics even when the histogram is unavailable", async () => {
  const runId = "f".repeat(64);
  const secondRunId = "0".repeat(64);
  const passengerMetrics = {
    total_affected_passengers: 1200, successful_connections: 1111, missed_connections: 50,
    average_transfer_time_s: 85.25, average_passenger_delay_s: 0,
  };
  vi.stubEnv("VITE_API_URL", "https://api.example.test");
  // The cached response is missing its histogram and reports a different total.
  const fetchMock = vi.fn().mockResolvedValueOnce(Response.json({
    run_id: runId,
    passenger_metrics: { ...passengerMetrics, total_affected_passengers: 1300 },
  })).mockResolvedValueOnce(new Response(null, { status: 404 }));
  vi.stubGlobal("fetch", fetchMock);
  usePlaybackStore.setState({ data: { ...run, run_id: runId, passenger_metrics: passengerMetrics } });

  render(<ResultsView />);
  seek(run.duration_s);
  expect(values()).toEqual(["1,200", "1,111", "50", "1 min 25 s", "0 s"]);
  await screen.findByText(/Could not load connection times/);
  expect(values()).toEqual(["1,200", "1,111", "50", "1 min 25 s", "0 s"]);
  expect(fetchMock).toHaveBeenCalledWith(
    `https://api.example.test/simulation/runs/${runId}/results`, expect.anything(),
  );

  // The second run has outcome records but its cached results are unavailable.
  act(() => usePlaybackStore.setState({ data: { ...run, run_id: secondRunId } }));
  expect(values()).toEqual(["3", "1", "2", "2 min 13 s", "38 s"]);
  await screen.findByText(/Could not load connection times/);
});

it("loads the sensitivity sweep again when Retry is pressed", async () => {
  vi.stubEnv("VITE_API_URL", "https://api.example.test");
  vi.stubGlobal("ResizeObserver", SizedResizeObserver);
  // The first sweep request fails and the second succeeds; the histogram is not under test.
  const sweep = vi.fn()
    .mockResolvedValueOnce(new Response(null, { status: 500 }))
    .mockResolvedValueOnce(Response.json(sensitivityResponse()));
  vi.stubGlobal("fetch", vi.fn((url: string) => url.includes("/sensitivity/")
    ? sweep()
    : Promise.resolve(new Response(null, { status: 404 }))));
  usePlaybackStore.setState({
    data: { ...run, run_id: "a".repeat(64) }, selectedConnectionId: "mcgill",
  });

  render(<ResultsView />);
  fireEvent.click(await screen.findByRole("button", { name: "Retry" }));
  expect(await screen.findByRole("region", { name: "Parameter sensitivity" })).toBeTruthy();
  expect(sweep).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
});
