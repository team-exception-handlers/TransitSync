// AI contribution: 50% or more AI-generated
// @vitest-environment jsdom
/**
 * Compare screen (US-4.1, #230): two labelled runs side by side that one
 * shared playback clock drives, with the holding badge only on the side
 * that holds.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import App from "../../src/app";
import { stationViewData } from "../../src/data/station-view-data";
import { DEFAULT_RUN_SETTINGS } from "../../src/lib/run-settings";
import type { ComparisonRunner, SimulationComparison } from "../../src/lib/simulation-api";
import { EMPTY_COMPARISON, useComparisonStore } from "../../src/store/use-comparison-store";
import { usePlaybackStore } from "../../src/store/use-playback-store";
import { useRunSettingsStore } from "../../src/store/use-run-settings-store";
import { useViewStore } from "../../src/store/use-view-store";
import type { PassengerOutcome, StationViewData, TimeSeriesData } from "../../src/types/station-view";
import { SizedResizeObserver } from "../fixtures/sized-resize-observer";
import { MCGILL_SUMMARY } from "../fixtures/simulation-summary";

const HOLDING_TITLE = "With holding · Connection protection";
const CHART_TITLE = "Transfer delay: holding vs no holding";

/** A time series with one 30 s hold starting at `holdAt`, or none. */
function timeSeries(holdAt: number | null): TimeSeriesData {
  return {
    start_s: 0, end_s: 360, bucket_s: 180, buckets: [],
    hold_events: holdAt === null ? [] : [{
      time_s: holdAt, train_id: "metro-1", station_id: "metro_mcgill",
      platform_id: "metro_mcgill_p1", applied_s: 30,
    }],
  };
}

/** One transferring passenger who leaves on their connecting train at `departure_s`. */
function leaves(passenger_id: string, departure_s: number | null): PassengerOutcome {
  return {
    passenger_id, connection_id: "c", alighting_s: 0, platform_arrival_s: null,
    missed_train_ids: [], boarded_train_id: null, boarding_s: null, departure_s,
    transfer_time_s: null, delay_s: null, status: departure_s === null ? "pending" : "made",
  };
}

// Holding gets a out 200 s sooner and b 50 s later; c changes by 10 s and d
// never leaves. Net: -200 + 50 - 10 = -160 s.
const HOLDING_RUN: StationViewData = {
  ...stationViewData, time_series: timeSeries(100),
  passenger_outcomes: [leaves("a", 100), leaves("b", 250), leaves("c", 300), leaves("d", null)],
};
const NO_HOLDING_RUN: StationViewData = {
  ...stationViewData, time_series: timeSeries(null),
  passenger_outcomes: [leaves("a", 300), leaves("b", 200), leaves("c", 310), leaves("d", null)],
};
const PAIR: SimulationComparison = {
  holding: HOLDING_RUN,
  noHolding: NO_HOLDING_RUN,
  holdingStrategy: "connection_protection",
  startingConditions: { serviceDate: "2026-10-05", masterSeed: 42, duration_s: 360 },
  passengerSplit: {
    better_off: 1, worse_off: 1, unaffected: 1, not_compared: 1,
    left_in_one_run: 0, unaffected_threshold_s: 30,
    total_time_saved_s: 200, total_time_lost_s: 50,
    average_time_saved_s: 200, average_time_lost_s: 50,
  },
};

/** Small valid summaries supplied by the paired runner, independent of playback. */
function comparisonDistributions(): NonNullable<SimulationComparison["distributions"]> {
  return {
    holding: {
      bins: [{ lower_s: 0, upper_s: 600, count: 1 }],
      observed_count: 1,
      incomplete_count: 0,
      overflow_count: 0,
      median_s: 60,
      p95_s: 60,
    },
    noHolding: {
      bins: [{ lower_s: 0, upper_s: 600, count: 1 }],
      observed_count: 1,
      incomplete_count: 0,
      overflow_count: 0,
      median_s: 120,
      p95_s: 120,
    },
  };
}

const panel = (name: string) => screen.getByRole("region", { name });
/** The simulation time each panel's canvas announces, e.g. "120.0". */
function panelTimes(): string[] {
  return [panel("No holding"), panel(HOLDING_TITLE)].map((region) => {
    const label = within(region).getByLabelText(/simulation seconds/).getAttribute("aria-label") ?? "";
    return /at ([\d.]+) simulation seconds/.exec(label)?.[1] ?? "";
  });
}

/** The canvas inside one panel. */
const canvasIn = (name: string) => within(panel(name)).getByLabelText(/simulation seconds/);
/** The followed passenger's value for one readout row in one panel. */
const journeyIn = (name: string, row: string) =>
  within(panel(name)).getByText(row).nextSibling?.textContent;

/** Render the app on the Compare screen and wait for the pair to appear. */
async function openCompare(runner: ComparisonRunner | null = vi.fn<ComparisonRunner>(async () => PAIR)) {
  render(<App runLoader={null} comparisonRunner={runner} />);
  fireEvent.click(within(screen.getByRole("navigation", { name: "Workspace" }))
    .getByRole("button", { name: "Compare" }));
  if (runner !== null) await screen.findByRole("region", { name: "No holding" });
  return runner;
}

beforeEach(() => {
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  useViewStore.setState({ activeView: "station" });
  useComparisonStore.setState(EMPTY_COMPARISON);
  useRunSettingsStore.setState({ draft: DEFAULT_RUN_SETTINGS, applied: {} });
  usePlaybackStore.setState({
    data: null, currentTime_s: 0, selectedConnectionId: null,
    availableRuns: [], availableConnections: null, isPlaying: false, updatedAt_ms: null
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("CompareView", () => {
  it("shows both labelled runs and their shared starting conditions", async () => {
    const runner = await openCompare();

    expect(runner).toHaveBeenCalledTimes(1);
    expect(within(panel("No holding")).getByLabelText(/^No holding: /)).toBeDefined();
    expect(within(panel(HOLDING_TITLE)).getByLabelText(/^With holding/)).toBeDefined();
    expect(screen.getByText("Same starting conditions: 2026-10-05 · seed 42")).toBeDefined();
    expect(screen.getByText("Both runs loaded · one shared playback clock")).toBeDefined();
  });

  it("builds up each side's time saved and lost, mirrored, as playback runs", async () => {
    await openCompare();
    const value = (name: string, label: string) =>
      within(panel(name)).getByText(label).nextSibling?.textContent;

    // At 0 s nobody has left, so nothing is counted yet (US-4.3 criterion 2)
    expect(value(HOLDING_TITLE, "Time saved (better off)")).toBe("0 s · 0 passengers");
    expect(screen.getByText(/4 not compared yet/)).toBeDefined();

    act(() => usePlaybackStore.getState().seek(360));
    expect(value(HOLDING_TITLE, "Time saved (better off)")).toBe("3 min 20 s · 1 passenger");
    expect(value(HOLDING_TITLE, "Time lost (worse off)")).toBe("50 s · 1 passenger");
    expect(value("No holding", "Time saved (better off)")).toBe("50 s · 1 passenger");
    expect(value("No holding", "Time lost (worse off)")).toBe("3 min 20 s · 1 passenger");
    expect(screen.getByText(/1 passenger unaffected \(30 s or less\)/)).toBeDefined();
    expect(screen.getByText(/1 not compared yet/)).toBeDefined();
    expect(screen.getByText(/holding saved 2 min 40 s in total/)).toBeDefined();
  });

  it("runs the API defaults, not unrun slider values, before anything is run", async () => {
    // The user moved a slider but never clicked "Run scenario".
    useRunSettingsStore.getState().update({ transfer_volume: 80 });

    const runner = await openCompare();

    // No control cannot be the holding side, so Connection protection stands in for it
    expect(runner).toHaveBeenCalledWith(expect.any(String),
      { ...DEFAULT_RUN_SETTINGS, strategy: "connection_protection" }, expect.anything());
  });

  it("keeps both panels on the same time through seek, play and pause", async () => {
    await openCompare();
    act(() => usePlaybackStore.getState().seek(120));
    expect(panelTimes()).toEqual(["120.0", "120.0"]);

    // Ten wall-clock seconds of playback at 1x move both panels by ten seconds.
    const now = vi.spyOn(performance, "now").mockReturnValue(1_000);
    act(() => usePlaybackStore.getState().play());
    now.mockReturnValue(11_000);
    act(() => usePlaybackStore.getState().advance());
    act(() => usePlaybackStore.getState().pause());

    expect(panelTimes()).toEqual(["130.0", "130.0"]);
  });

  it("rewinds both panels with the shared rewind button", async () => {
    await openCompare();
    act(() => usePlaybackStore.getState().seek(120));

    fireEvent.click(screen.getByRole("button", { name: "Rewind 30 seconds" }));

    expect(panelTimes()).toEqual(["90.0", "90.0"]);
  });

  it("shows the holding badge only on the holding side, only during the hold", async () => {
    await openCompare();

    act(() => usePlaybackStore.getState().seek(110));
    expect(within(panel(HOLDING_TITLE)).getByText("Holding")).toBeDefined();
    expect(within(panel("No holding")).queryByText("Holding")).toBeNull();
    expect(within(panel(HOLDING_TITLE)).getByText("Holds so far").nextSibling?.textContent).toBe("1");

    // The hold lasts 30 s from t = 100, so it is over at t = 130.
    act(() => usePlaybackStore.getState().seek(130));
    expect(within(panel(HOLDING_TITLE)).queryByText("Holding")).toBeNull();
  });

  it("updates one outcome panel per scenario at the same playhead", async () => {
    const finalMetrics = {
      total_affected_passengers: 4, successful_connections: 3, missed_connections: 0,
      average_transfer_time_s: 120, average_passenger_delay_s: 0,
    };
    await openCompare(vi.fn<ComparisonRunner>(async () => ({
      ...PAIR,
      holding: { ...HOLDING_RUN, passenger_metrics: finalMetrics },
      noHolding: { ...NO_HOLDING_RUN, passenger_metrics: { ...finalMetrics, average_transfer_time_s: 182 } },
    })));
    const values = (title: string) => {
      const outcomes = within(panel(title)).getByRole("region", { name: "Connection outcomes" });
      return within(outcomes).getAllByRole("definition").map((item) => item.textContent);
    };

    const slider = screen.getByRole("slider", { name: "Seek simulation time" });
    fireEvent.change(slider, { target: { value: "100" } });
    expect(values(HOLDING_TITLE)).toEqual(["4", "1", "0", "—", "—"]);
    expect(values("No holding")).toEqual(["4", "0", "0", "—", "—"]);

    fireEvent.change(slider, { target: { value: "360" } });
    expect(values(HOLDING_TITLE)).toEqual(["4", "3", "0", "2 min 0 s", "0 s"]);
    expect(values("No holding")).toEqual(["4", "3", "0", "3 min 2 s", "0 s"]);
  });

  it("starts both runs at time 0 when a new pair loads", async () => {
    render(<App runLoader={null} comparisonRunner={null} />);
    act(() => usePlaybackStore.getState().seek(200));
    cleanup();

    await openCompare();

    expect(usePlaybackStore.getState().currentTime_s).toBe(0);
  });

  it("explains that comparing needs the API when there is no runner", async () => {
    await openCompare(null);

    expect(screen.getByText(/Comparing runs needs the simulation API/)).toBeDefined();
    expect(screen.queryByRole("region", { name: "No holding" })).toBeNull();
  });

  it("hides the previous connection's runs when loading a new connection fails", async () => {
    const runner = vi.fn<ComparisonRunner>(async () => PAIR);
    await openCompare(runner);
    const { availableRuns, selectedConnectionId } = usePlaybackStore.getState();
    const other = availableRuns.flatMap((run) => run.connections)
      .find((connection) => connection.id !== selectedConnectionId);
    if (other === undefined) throw new Error("The mock runs need a second connection");

    runner.mockRejectedValueOnce(new Error("The simulation run failed on the server (HTTP 500)."));
    act(() => usePlaybackStore.getState().selectConnection(other.id));

    expect((await screen.findByRole("alert")).textContent).toContain("HTTP 500");
    expect(screen.getByRole("heading", { level: 1 }).textContent).toContain(other.label);
    // The stored pair is for the first connection, so neither panel nor its
    // starting conditions may sit under the new heading.
    expect(screen.queryByRole("region", { name: "No holding" })).toBeNull();
    expect(screen.queryByRole("region", { name: HOLDING_TITLE })).toBeNull();
    expect(screen.queryByText(/Same starting conditions/)).toBeNull();
    expect(screen.queryByRole("region", { name: CHART_TITLE })).toBeNull();

    // Hide the previous connection's completed passenger results too.
    expect(screen.queryByRole("table", {
      name: "Passenger comparison results",
    })).toBeNull();
  });

  it("follows a passenger clicked in one panel in both panels as playback runs (#238, #239)", async () => {
    await openCompare();
    expect(screen.getByText("Click a passenger in either panel to follow them in both runs.")).toBeDefined();
    // p-001 is walking at (389, 135) at t = 85 in the shared fixture; jsdom draws unscaled
    act(() => usePlaybackStore.getState().seek(85));

    fireEvent.click(canvasIn("No holding"), { clientX: 391, clientY: 137 });

    for (const name of ["No holding", HOLDING_TITLE]) {
      expect(canvasIn(name).getAttribute("aria-label")).toContain("following passenger p-001");
      expect(journeyIn(name, "Where now")).toBe("Walking the transfer corridor");
      expect(journeyIn(name, "Train or connection")).toBe("Transfer at McGill");
      expect(journeyIn(name, "Connection outcome")).toBe("Not decided yet");
    }
    expect(screen.getByText(/Following passenger/).textContent).toContain("p-001 in both runs");

    // They board at 170 s, and the highlight stays through playback
    act(() => usePlaybackStore.getState().seek(170));
    expect(journeyIn(HOLDING_TITLE, "Where now")).toBe("On board, waiting to leave");
    expect(canvasIn(HOLDING_TITLE).getAttribute("aria-label")).toContain("following passenger p-001");
  });

  it("stops following in both panels with the Stop following button", async () => {
    await openCompare();
    act(() => useComparisonStore.getState().selectPassenger("p-001"));

    fireEvent.click(screen.getByRole("button", { name: "Stop following" }));

    expect(useComparisonStore.getState().selectedPassengerId).toBeNull();
    for (const name of ["No holding", HOLDING_TITLE]) {
      expect(canvasIn(name).getAttribute("aria-label")).not.toContain("following");
      expect(within(panel(name)).queryByText("Where now")).toBeNull();
    }
  });

  // Edge: the followed passenger is in the no-holding run only
  it("says the passenger is not in a run that does not have them", async () => {
    const holding = { ...HOLDING_RUN, passenger_tracks: HOLDING_RUN.passenger_tracks.slice(1) };
    await openCompare(vi.fn<ComparisonRunner>(async () => ({ ...PAIR, holding })));
    act(() => usePlaybackStore.getState().seek(85));

    fireEvent.click(canvasIn("No holding"), { clientX: 391, clientY: 137 });

    expect(journeyIn("No holding", "Where now")).toBe("Walking the transfer corridor");
    expect(journeyIn(HOLDING_TITLE, "Where now")).toBe("Not in this run");
    expect(journeyIn(HOLDING_TITLE, "Connection outcome")).toBe("Not in this run");
  });

  it("shows the delay chart for the strategy that ran, under the split summary (#275)", async () => {
    await openCompare();

    const chart = screen.getByRole("region", { name: CHART_TITLE });
    const legend = within(chart).getAllByRole("listitem").map((item) => item.textContent);
    expect(legend).toStrictEqual(["No holding", "Holding (Connection protection)"]);
    // The summary has no role or label of its own, and its class is shared, so find it by its text
    const summary = screen.getByText(/not compared yet/);
    const playback = screen.getByRole("region", { name: "Shared playback" });
    expect(summary.compareDocumentPosition(chart) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(chart.compareDocumentPosition(playback) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("plots each run's own passenger delays on its own line (#275)", async () => {
    // Report a size so Recharts draws; nothing here clicks the canvases
    vi.stubGlobal("ResizeObserver", SizedResizeObserver);
    // 360 s run = buckets [0, 300) and [300, 360]. No holding has a delay in both,
    // holding only in the first, so a swapped pair would draw the dots the other way
    const withDelay = (passenger_id: string, alighting_s: number, delay_s: number): PassengerOutcome =>
      ({ ...leaves(passenger_id, 100), alighting_s, delay_s });
    const holding = { ...HOLDING_RUN, passenger_outcomes: [withDelay("a", 10, 0)] };
    const noHolding = { ...NO_HOLDING_RUN, passenger_outcomes: [withDelay("a", 10, 200), withDelay("b", 310, 60)] };
    await openCompare(vi.fn<ComparisonRunner>(async () => ({ ...PAIR, holding, noHolding })));

    const chart = screen.getByRole("region", { name: CHART_TITLE });
    const dots = Array.from(chart.querySelectorAll(".recharts-line-dots"))
      .map((group) => group.querySelectorAll(".recharts-line-dot").length);
    expect(dots).toStrictEqual([2, 1]);
  });

  it("leads the chart with the difference between the two runs (#278)", async () => {
    // d now leaves at 160 s with holding and is still waiting without it, so the
    // run end (360 s) stands in. Holding (100 + 250 + 300 + 160) / 4 = 202.5 s, no
    // holding (300 + 200 + 310 + 360) / 4 = 292.5 s
    const outcomes = [leaves("a", 100), leaves("b", 250), leaves("c", 300), leaves("d", 160)];
    await openCompare(vi.fn<ComparisonRunner>(async () =>
      ({ ...PAIR, holding: { ...HOLDING_RUN, passenger_outcomes: outcomes } })));

    const values = Array.from(panel("Difference in time to depart").querySelectorAll("dd"));
    expect(values.map((value) => value.textContent)).toStrictEqual(["292.5 s", "202.5 s", "−90.0 s"]);
  });

  it("reports a failed load as an alert", async () => {
    const failing = vi.fn<ComparisonRunner>(async () => {
      throw new Error("The simulation run failed on the server (HTTP 500).");
    });
    render(<App runLoader={null} comparisonRunner={failing} />);
    act(() => useViewStore.getState().setView("compare"));

    expect((await screen.findByRole("alert")).textContent).toContain("HTTP 500");
    expect(screen.getByText("Comparison failed")).toBeDefined();
  });

  it("shows the summary board from the paired runner above the panels (US-12.1)", async () => {
    await openCompare(vi.fn<ComparisonRunner>(async () => ({ ...PAIR, summary: MCGILL_SUMMARY })));
    const board = screen.getByRole("region", { name: "Simulation summary" });
    expect(within(board).getByText("+77 connections")).toBeDefined();
    // Above the panels in document order, so the headline is read first
    expect(board.compareDocumentPosition(panel("No holding")) & Node.DOCUMENT_POSITION_FOLLOWING)
      .toBeTruthy();
  });

  it("shows both strategy distributions supplied by the paired runner", async () => {
    const distributions = comparisonDistributions();
    await openCompare(vi.fn<ComparisonRunner>(async () => ({
      ...PAIR,
      distributions,
    })));

    const histogram = screen.getByRole("region", {
      name: "Connection time distribution",
    });
    const legend = within(histogram).getByRole("list", {
      name: "Strategy legend",
    });

    expect(within(legend).getAllByRole("listitem").map((item) => item.textContent))
      .toEqual(["Connection protection", "No control"]);
    expect(histogram.querySelectorAll('[data-series="selected"]')).toHaveLength(1);
    expect(histogram.querySelectorAll('[data-series="comparison"]')).toHaveLength(1);
  });

  it("keeps the runs, delay chart, and split when overlay boundaries differ", async () => {
    const distributions = comparisonDistributions();
    distributions.noHolding.bins[0].upper_s = 900;
    await openCompare(vi.fn<ComparisonRunner>(async () => ({
      ...PAIR,
      distributions,
    })));

    expect(screen.getByRole("alert").textContent)
      .toBe("Comparison unavailable: histogram bins differ.");
    expect(panel("No holding")).toBeDefined();
    expect(panel(HOLDING_TITLE)).toBeDefined();
    expect(screen.getByRole("region", { name: CHART_TITLE })).toBeDefined();
    expect(screen.getByText(/not compared yet/)).toBeDefined();
    expect(screen.queryByText("Comparison failed")).toBeNull();

    const histogram = screen.getByRole("region", {
      name: "Connection time distribution",
    });
    expect(histogram.querySelectorAll('[data-series="selected"]')).toHaveLength(1);
    expect(histogram.querySelectorAll('[data-series="comparison"]')).toHaveLength(0);
  });

  it("shows completed group counts and averages before playback", async () => {
    await openCompare();

    const table = screen.getByRole("table", {
      name: "Passenger comparison results",
    });
    const cells = (name: string) =>
      within(within(table).getByRole("row", { name }))
        .getAllByRole("cell")
        .map((cell) => cell.textContent);

    expect(cells("Better off 1 200.0 s gained"))
      .toEqual(["1", "200.0 s gained"]);
    expect(cells("Worse off 1 50.0 s lost"))
      .toEqual(["1", "50.0 s lost"]);
    expect(cells("Unaffected 1 -")).toEqual(["1", "-"]);

    // Seeking changes playback statistics, not completed comparison results.
    act(() => usePlaybackStore.getState().seek(360));

    expect(cells("Better off 1 200.0 s gained"))
      .toEqual(["1", "200.0 s gained"]);
  });

  it("updates counts and averages when the paired results change", async () => {
    await openCompare();

    act(() => useComparisonStore.setState({
      passengerSplit: {
        ...PAIR.passengerSplit,
        better_off: 2,
        total_time_saved_s: 121,
        average_time_saved_s: 60.5,
      },
    }));

    const table = screen.getByRole("table", {
      name: "Passenger comparison results",
    });
    const row = within(table).getByRole("row", {
      name: "Better off 2 60.5 s gained",
    });

    expect(within(row).getAllByRole("cell").map((cell) => cell.textContent))
      .toEqual(["2", "60.5 s gained"]);
  });

  it("shows no average for empty better-off and worse-off groups", async () => {
    await openCompare(vi.fn<ComparisonRunner>(async () => ({
      ...PAIR,
      passengerSplit: {
        ...PAIR.passengerSplit,
        better_off: 0,
        worse_off: 0,
        unaffected: 3,
        total_time_saved_s: 0,
        total_time_lost_s: 0,
        average_time_saved_s: null,
        average_time_lost_s: null,
      },
    })));

    const table = screen.getByRole("table", {
      name: "Passenger comparison results",
    });

    expect(within(table).getByRole("row", {
      name: "Better off 0 - gained",
    })).toBeDefined();
    expect(within(table).getByRole("row", {
      name: "Worse off 0 - lost",
    })).toBeDefined();
    expect(within(table).queryByText(/NaN|Infinity/)).toBeNull();
  });

});
