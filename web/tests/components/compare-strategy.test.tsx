// AI contribution: 50% or more AI-generated
// @vitest-environment jsdom
// Choosing the holding strategy on Compare (US-6.2, #277), through the whole app
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import App from "../../src/app";
import { runPairedComparison, type PairedComparison } from "../../src/lib/paired-comparison";
import { DEFAULT_RUN_SETTINGS } from "../../src/lib/run-settings";
import type { ComparisonRunner, SimulationComparison } from "../../src/lib/simulation-api";
import { EMPTY_COMPARISON, useComparisonStore } from "../../src/store/use-comparison-store";
import { usePlaybackStore } from "../../src/store/use-playback-store";
import { useRunSettingsStore } from "../../src/store/use-run-settings-store";
import { useViewStore } from "../../src/store/use-view-store";
import type { RunSettings, StrategyName } from "../../src/types/run-settings";
import type { StationViewData } from "../../src/types/station-view";
import { COMPARISON_PAIR } from "../fixtures/comparison-pair";
import { MCGILL_SUMMARY, NO_HOLD_SUMMARY } from "../fixtures/simulation-summary";
import { SizedResizeObserver } from "../fixtures/sized-resize-observer";

vi.mock("../../src/lib/paired-comparison", async (original) => ({
  ...await original<object>(), runPairedComparison: vi.fn(),
}));

const AVERAGED: PairedComparison = {
  holdingStrategy: "connection_protection", replications: 4, confidenceLevel: 0.9,
  holding: [{ start_s: 0, runs_used: 4, mean_s: 200, range_s: [190, 210], capped: 0, left_out: 0, passengers: 20 }],
  noHolding: [{ start_s: 0, runs_used: 4, mean_s: 240, range_s: [225, 255], capped: 0, left_out: 0, passengers: 20 }],
  difference: {
    holding_mean_s: 200, no_holding_mean_s: 240, difference_s: -40, range_s: [-55, -25], runs_used: 4,
  },
};
const AVERAGED_CHART = "Time to depart: holding vs no holding";

// Like the API, the pair names the strategy it was asked to run
const pairFor = (settings: RunSettings): SimulationComparison =>
  ({ ...COMPARISON_PAIR, holdingStrategy: settings.strategy });
// Lines only show when someone transferred
const RUN_WITH_PASSENGER: StationViewData = { ...COMPARISON_PAIR.holding, passenger_outcomes: [{
  passenger_id: "a", connection_id: "c", alighting_s: 0, platform_arrival_s: null,
  missed_train_ids: [], boarded_train_id: null, boarding_s: null, departure_s: 60,
  transfer_time_s: null, delay_s: 0, status: "made",
}] };
const runner = vi.fn<ComparisonRunner>();

const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });
const region = (name: string | RegExp) => screen.queryByRole("region", { name });
const card = (name: RegExp) => within(screen.getByRole("group", { name: "Holding strategy" }))
  .getByRole<HTMLInputElement>("radio", { name });
const pick = (name: RegExp) => act(async () => { fireEvent.click(card(name)); });
const goTo = (screenName: string) => act(async () => {
  fireEvent.click(within(screen.getByRole("navigation", { name: "Workspace" }))
    .getByRole("button", { name: screenName }));
});
// Strategies sent to the runner so far, in order
const requested = () => runner.mock.calls.map(([, settings]) => settings.strategy);
// The strategy named by the results: the holding panel's title and the chart legend
const resultLabels = () => [
  screen.getByRole("heading", { name: /^With holding/ }).textContent,
  within(screen.getByRole("list", { name: "Strategies" })).getByText(/^Holding/).textContent,
];
const labelsFor = (label: string) => [`With holding · ${label}`, `Holding (${label})`];

// What "Run scenario" does once its run is on screen
async function runScenario(strategy: StrategyName) {
  const connectionId = usePlaybackStore.getState().selectedConnectionId ?? "";
  await act(async () => useRunSettingsStore.getState()
    .markApplied(connectionId, { ...DEFAULT_RUN_SETTINGS, strategy }));
}

async function runAverage() {
  fireEvent.click(button("Average of 10 runs"));
  await act(async () => { fireEvent.click(button("Run 10 times")); });
}

// A request that settles only when the test says so
function deferRun() {
  let resolve!: (pair: SimulationComparison) => void;
  runner.mockImplementationOnce(() => new Promise((onResolve) => { resolve = onResolve; }));
  return (settings: RunSettings) => act(async () => resolve(pairFor(settings)));
}

// Every test starts on Compare with the default pair loaded
beforeEach(async () => {
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  vi.stubGlobal("ResizeObserver", SizedResizeObserver);
  vi.stubEnv("VITE_API_URL", "http://api.test");
  vi.mocked(runPairedComparison).mockReset().mockResolvedValue(AVERAGED);
  runner.mockReset().mockImplementation(async (_connectionId, settings) => pairFor(settings));
  useViewStore.setState({ activeView: "station" });
  useComparisonStore.setState(EMPTY_COMPARISON);
  useRunSettingsStore.setState({ draft: DEFAULT_RUN_SETTINGS, applied: {}, pickedStrategy: null });
  usePlaybackStore.setState({
    data: null, currentTime_s: 0, selectedConnectionId: null,
    availableRuns: [], availableConnections: null, isPlaying: false, updatedAt_ms: null,
  });
  render(<App runLoader={null} comparisonRunner={runner} />);
  await goTo("Compare");
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("holding strategy on Compare", () => {
  it("starts on Connection protection when the last run had no holding", () => {
    expect(card(/^Connection protection/).checked).toBe(true);
    expect(requested()).toEqual(["connection_protection"]);
    expect(resultLabels()).toEqual(labelsFor("Connection protection"));
  });

  it("runs a picked strategy once and shows its results", async () => {
    await pick(/^Adaptive/);

    expect(card(/^Adaptive/).checked).toBe(true);
    expect(requested()).toEqual(["connection_protection", "adaptive"]);
    expect(resultLabels()).toEqual(labelsFor("Adaptive"));
  });

  it.each([
    ["says why the lines match when the strategy never held a train", NO_HOLD_SUMMARY, true],
    ["gives no reason when trains were held", MCGILL_SUMMARY, false],
    ["gives no reason when the API sent no summary to tell", undefined, false],
  ])("%s", async (_case, summary, explained) => {
    runner.mockImplementationOnce(async (_connectionId, settings) =>
      ({ ...pairFor(settings), holding: RUN_WITH_PASSENGER, noHolding: RUN_WITH_PASSENGER, summary }));
    await pick(/^Adaptive/);

    expect(resultLabels()).toEqual(labelsFor("Adaptive"));
    expect(screen.queryByText(/^This strategy never held a train/) !== null).toBe(explained);
  });

  it("turns Coordinated off and says why", () => {
    expect(card(/^Coordinated.*it takes too long to compare\.$/).disabled).toBe(true);
  });

  it("says when the last run's strategy was replaced, until the user picks one", async () => {
    const note = "Your last run used Coordinated, which can't be compared here, so this shows Connection protection.";
    await runScenario("rolling_horizon");
    expect(card(/^Connection protection/).checked).toBe(true);
    expect(screen.getByText(note)).toBeDefined();

    await pick(/^Adaptive/);
    // Matched by its start, since its end names the strategy now shown
    expect(screen.queryByText(/^Your last run used/)).toBeNull();
  });

  it.each<StrategyName>(["no_control", "adaptive"])(
    "has nothing to explain after a %s run", async (strategy) => {
      await runScenario(strategy);
      expect(screen.queryByText(/^Your last run used/)).toBeNull();
    });

  it("leaves the setup form and the last run's settings alone", async () => {
    await runScenario("headway_regulation");
    const before = useRunSettingsStore.getState();
    await pick(/^Adaptive/);

    const after = useRunSettingsStore.getState();
    expect(after.draft).toBe(before.draft);
    expect(after.applied).toBe(before.applied);
  });

  it("keeps the pick and its results while another screen is open", async () => {
    await pick(/^Adaptive/);
    await goTo("Results");
    await goTo("Compare");

    expect(card(/^Adaptive/).checked).toBe(true);
    expect(requested()).toEqual(["connection_protection", "adaptive"]);
  });

  it("runs the same pick for another connection", async () => {
    await pick(/^Adaptive/);
    const { availableRuns, selectedConnectionId } = usePlaybackStore.getState();
    const other = availableRuns.flatMap((run) => run.connections)
      .find((connection) => connection.id !== selectedConnectionId);
    if (other === undefined) throw new Error("The mock runs need a second connection");
    await act(async () => usePlaybackStore.getState().selectConnection(other.id));

    expect(card(/^Adaptive/).checked).toBe(true);
    expect(runner).toHaveBeenLastCalledWith(
      other.id, { ...DEFAULT_RUN_SETTINGS, strategy: "adaptive" }, expect.anything());
  });

  it("follows the next scenario run instead of an older pick", async () => {
    await pick(/^Adaptive/);
    await runScenario("schedule_based");

    expect(card(/^Schedule-based/).checked).toBe(true);
    expect(resultLabels()).toEqual(labelsFor("Schedule-based holding"));
  });

  it("names the new strategy as running while the old results keep their own name", async () => {
    const finish = deferRun();
    await pick(/^Adaptive/);

    expect(screen.getByText("Running Adaptive and No holding…")).toBeDefined();
    expect(resultLabels()).toEqual(labelsFor("Connection protection"));
    await finish({ ...DEFAULT_RUN_SETTINGS, strategy: "adaptive" });
    expect(resultLabels()).toEqual(labelsFor("Adaptive"));
  });

  it("keeps the old results after a failure and can try the same strategy again", async () => {
    runner.mockRejectedValueOnce(new Error("The simulator is busy with other runs."));
    await pick(/^Adaptive/);

    expect(screen.getByRole("alert").textContent).toBe("The simulator is busy with other runs.");
    expect(resultLabels()).toEqual(labelsFor("Connection protection"));
    await act(async () => { fireEvent.click(button("Try again")); });

    expect(requested()).toEqual(["connection_protection", "adaptive", "adaptive"]);
    expect(resultLabels()).toEqual(labelsFor("Adaptive"));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("moves focus to the heading when Try again goes away, so the keyboard keeps its place", async () => {
    runner.mockRejectedValueOnce(new Error("The simulator is busy with other runs."));
    await pick(/^Adaptive/);
    button("Try again").focus();
    await act(async () => { fireEvent.click(button("Try again")); });

    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("heading", { level: 1 }));
  });

  it("shows only the last of two quick picks, even if the first answers later", async () => {
    const finishAdaptive = deferRun();
    await pick(/^Adaptive/);
    await pick(/^Headway regulation/);
    await finishAdaptive({ ...DEFAULT_RUN_SETTINGS, strategy: "adaptive" });

    expect(resultLabels()).toEqual(labelsFor("Headway regulation"));
    expect(screen.getByText(/^Both runs loaded/)).toBeDefined();
  });

  it("keeps the averaged chart open but clears the old strategy's average", async () => {
    await runAverage();
    expect(region(AVERAGED_CHART)).not.toBeNull();
    await pick(/^Adaptive/);

    expect(button("Average of 10 runs").getAttribute("aria-pressed")).toBe("true");
    expect(region(AVERAGED_CHART)).toBeNull();
  });

  it("shows the averaged difference with its chart, and clears it with the average", async () => {
    await runAverage();
    expect(screen.getByText("Faster with holding")).toBeDefined();

    await pick(/^Adaptive/);
    expect(screen.queryByText("Faster with holding")).toBeNull();
    expect(region("Difference in time to depart")).toBeNull();
  });

  it("names the strategy that gave the difference, not the one still loading", async () => {
    const differenceLabels = () => Array.from(
      region("Difference in time to depart")?.querySelectorAll("dt") ?? []).map((label) => label.textContent);
    runner.mockImplementation(async (_connectionId, settings) =>
      ({ ...pairFor(settings), timeToDepart: { holding_mean_s: 160, no_holding_mean_s: 220 } }));
    await pick(/^Adaptive/);
    expect(differenceLabels()).toContain("Holding (Adaptive)");

    deferRun();
    await pick(/^Headway regulation/);
    expect(differenceLabels()).toContain("Holding (Adaptive)");
  });

  it("averages the picked strategy", async () => {
    await pick(/^Adaptive/);
    await runAverage();

    expect(runPairedComparison).toHaveBeenLastCalledWith(
      expect.any(String), { ...DEFAULT_RUN_SETTINGS, strategy: "adaptive" }, { baseUrl: "http://api.test" });
  });

  it("keeps the average when the strategy already shown becomes the last run's", async () => {
    await runAverage();
    await runScenario("connection_protection");

    expect(requested()).toEqual(["connection_protection"]);
    expect(region(AVERAGED_CHART)).not.toBeNull();
  });
});
