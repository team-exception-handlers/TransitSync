// AI contribution: 50% or more AI-generated
// @vitest-environment jsdom
// Compare's switch to the average over several runs (US-6.2, #276), through the whole app
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import App from "../../src/app";
import { runPairedComparison, type PairedComparison } from "../../src/lib/paired-comparison";
import { DEFAULT_RUN_SETTINGS, STRATEGY_OPTIONS } from "../../src/lib/run-settings";
import { EMPTY_COMPARISON, useComparisonStore } from "../../src/store/use-comparison-store";
import { usePlaybackStore } from "../../src/store/use-playback-store";
import { useRunSettingsStore } from "../../src/store/use-run-settings-store";
import { useViewStore } from "../../src/store/use-view-store";
import type { RunSettings } from "../../src/types/run-settings";
import { COMPARISON_PAIR } from "../fixtures/comparison-pair";
import { SizedResizeObserver } from "../fixtures/sized-resize-observer";

vi.mock("../../src/lib/paired-comparison", async (original) => ({
  ...await original<object>(), runPairedComparison: vi.fn(),
}));

const SINGLE_CHART = "Transfer delay: holding vs no holding";
const AVERAGED_CHART = "Time to depart: holding vs no holding";

const AVERAGED: PairedComparison = {
  holdingStrategy: "connection_protection", replications: 4, confidenceLevel: 0.9,
  holding: [{ start_s: 0, runs_used: 4, mean_s: 200, range_s: [190, 210] }],
  noHolding: [{ start_s: 0, runs_used: 4, mean_s: 240, range_s: [225, 255] }],
};

const request = vi.mocked(runPairedComparison);
const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });
const chart = (name: string) => screen.queryByRole("region", { name });
const goTo = (screenName: string) => fireEvent.click(
  within(screen.getByRole("navigation", { name: "Workspace" })).getByRole("button", { name: screenName }),
);

// Run the selected connection with other settings, so Compare loads a new pair
async function runSettings(changes: Partial<RunSettings>) {
  const connectionId = usePlaybackStore.getState().selectedConnectionId ?? "";
  await act(async () => useRunSettingsStore.getState()
    .markApplied(connectionId, { ...DEFAULT_RUN_SETTINGS, ...changes }));
}

async function runAverage() {
  fireEvent.click(button("Average of 10 runs"));
  await act(async () => { fireEvent.click(button("Run 10 times")); });
}

// Every test starts on Compare with one pair loaded
beforeEach(async () => {
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  vi.stubGlobal("ResizeObserver", SizedResizeObserver);
  vi.stubEnv("VITE_API_URL", "http://api.test");
  request.mockReset().mockResolvedValue(AVERAGED);
  useViewStore.setState({ activeView: "station" });
  useComparisonStore.setState(EMPTY_COMPARISON);
  useRunSettingsStore.setState({ draft: DEFAULT_RUN_SETTINGS, applied: {} });
  usePlaybackStore.setState({
    data: null, currentTime_s: 0, selectedConnectionId: null,
    availableRuns: [], availableConnections: null, isPlaying: false, updatedAt_ms: null,
  });
  render(<App runLoader={null} comparisonRunner={async () => COMPARISON_PAIR} />);
  goTo("Compare");
  await screen.findByRole("region", { name: SINGLE_CHART });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("AveragedComparison", () => {
  it("starts on this run's chart and runs nothing until asked", () => {
    expect(button("This run").getAttribute("aria-pressed")).toBe("true");

    fireEvent.click(button("Average of 10 runs"));

    expect(button("Average of 10 runs").getAttribute("aria-pressed")).toBe("true");
    expect(button("This run").getAttribute("aria-pressed")).toBe("false");
    expect(chart(SINGLE_CHART)).toBeNull();
    expect(request).not.toHaveBeenCalled();
  });

  it("shows the averaged chart over the run's length, and switches back and forth", async () => {
    await runAverage();

    const averaged = screen.getByRole("region", { name: AVERAGED_CHART });
    expect(chart(SINGLE_CHART)).toBeNull();
    const ticks = Array.from(averaged.querySelectorAll(
      ".recharts-xAxis-tick-labels .recharts-cartesian-axis-tick-value",
    ));
    expect(ticks.map((tick) => tick.textContent)).toStrictEqual(["0m", "5m", "10m"]);
    // The run ends at the plot's right edge: 800 px less the 18 px margin
    expect(Number(ticks[2].getAttribute("x"))).toBeCloseTo(782, 6);

    fireEvent.click(button("This run"));
    expect(chart(SINGLE_CHART)).not.toBeNull();
    expect(chart(AVERAGED_CHART)).toBeNull();
    fireEvent.click(button("Average of 10 runs"));
    expect(chart(AVERAGED_CHART)).not.toBeNull();
    expect(request).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["full day", { run_length: "full_day" }, "Averages are only available for one-hour runs."],
    ["Coordinated", { strategy: "rolling_horizon" },
      "Averages are not available for Coordinated, which takes too long to repeat."],
  ] as const)("turns the button off for %s and says why", async (_name, changes, reason) => {
    await runSettings(changes);
    fireEvent.click(button("Average of 10 runs"));

    expect(button("Run 10 times").disabled).toBe(true);
    expect(screen.getByText(reason)).toBeDefined();
  });

  it.each(STRATEGY_OPTIONS.map((option) => option.name).filter((name) => name !== "rolling_horizon"))(
    "allows averages for one hour of %s", async (strategy) => {
      await runSettings({ strategy });
      fireEvent.click(button("Average of 10 runs"));

      expect(button("Run 10 times").disabled).toBe(false);
      expect(screen.queryByText(/Averages are/)).toBeNull();
    },
  );

  it("says the runs are going and blocks a second click", async () => {
    request.mockReturnValue(new Promise(() => {}));
    await runAverage();

    expect(screen.getByText("Running both strategies 10 times…")).toBeDefined();
    expect(button("Run 10 times").disabled).toBe(true);
  });

  it("explains a failure, keeps the pair on screen, and can try again", async () => {
    request.mockRejectedValueOnce(new Error("The simulator is busy with other runs."));
    await runAverage();

    expect(screen.getByRole("alert").textContent).toBe("The simulator is busy with other runs.");
    expect(chart("No holding")).not.toBeNull();
    await act(async () => { fireEvent.click(button("Try again")); });
    expect(chart(AVERAGED_CHART)).not.toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("keeps a run going and its result while another screen is open", async () => {
    let finish: (value: PairedComparison) => void = () => {};
    request.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    await runAverage();

    goTo("Results");
    await act(async () => finish(AVERAGED));
    goTo("Compare");

    expect(await screen.findByRole("region", { name: AVERAGED_CHART })).toBeDefined();
  });
});
