// AI contribution: 50% or more AI-generated
// @vitest-environment jsdom
/** The US-12.1 summary board: headline, saved against lost, holds and conditions. */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { SummaryBoard } from "../../src/components/summary-board";
import { stationViewData } from "../../src/data/station-view-data";
import type { SimulationSummary } from "../../src/lib/simulation-summary";
import { DEFAULT_RUN_SETTINGS } from "../../src/lib/run-settings";
import { EMPTY_COMPARISON, useComparisonStore } from "../../src/store/use-comparison-store";
import { MCGILL_SUMMARY, NO_HOLD_SUMMARY } from "../fixtures/simulation-summary";

afterEach(() => {
  cleanup();
  useComparisonStore.setState(EMPTY_COMPARISON);
});

const CONDITIONS = { serviceDate: "2026-10-05", masterSeed: 42, duration_s: 3600 };

function renderBoard(summary: SimulationSummary, holding = stationViewData) {
  render(<SummaryBoard summary={summary} holding={holding}
    holdingStrategy="connection_protection" conditions={CONDITIONS} />);
}

it("leads with connections gained, then time saved against time lost", () => {
  renderBoard(MCGILL_SUMMARY);
  expect(screen.getByText("+77 connections")).toBeDefined();
  expect(screen.getByText("803 made with holding against 726 without")).toBeDefined();
  // 10,350 s = 172.5 min and 27,650 s = 460.8 min, rounded
  expect(screen.getByText("173 passenger-minutes")).toBeDefined();
  expect(screen.getByText("461 passenger-minutes")).toBeDefined();
  expect(screen.getByText("by 80 passengers who caught a held train")).toBeDefined();
});

it("shows the holds used and the conditions both runs shared", () => {
  const holding = {
    ...stationViewData,
    operating_rules: {
      max_hold_time: 60, min_safe_gap: 90,
      rule_action_map: { max_hold_exceeded: "CLAMP", headway_violation: "REFUSE", one_hop_violation: "REFUSE" },
    },
  };
  renderBoard(MCGILL_SUMMARY, holding);
  expect(screen.getByText("4 holds")).toBeDefined();
  expect(screen.getByText("typical 15 s, longest 45 s")).toBeDefined();
  expect(screen.getByText(/Connection protection · 2026-10-05 · seed 42 · 1 h 0 min run · holds up to 1 min 0 s/))
    .toBeDefined();
  expect(screen.getByText(/one seed\. Run the average below for a confidence range/)).toBeDefined();
});

it("says the strategy never held when there were no holds", () => {
  renderBoard(NO_HOLD_SUMMARY);
  expect(screen.getByText("No change in connections")).toBeDefined();
  expect(screen.getByText("The strategy never held a train")).toBeDefined();
  // The mock run has no operating rules, so no hold limit is claimed
  expect(screen.queryByText(/holds up to/)).toBeNull();
});

it("shows a loss with a minus sign and an unrecorded time lost as such", () => {
  renderBoard({
    ...MCGILL_SUMMARY, connections_made_holding: 725, connections_gained: -1, time_lost_s: null,
  });
  expect(screen.getByText("−1 connection")).toBeDefined();
  expect(screen.getByText("Not recorded")).toBeDefined();
});

// Ten runs at 90%, so a hard-coded 10 or 95% cannot pass
const range = (mean: number, interval: [number, number]) =>
  ({ mean, confidence_interval: interval, replications_used: 10 });
const AVERAGED = {
  holdingStrategy: "connection_protection", replications: 10, confidenceLevel: 0.9,
  holding: [], noHolding: [], difference: null,
  summaryRanges: {
    connections_gained: range(3, [-1.6, 7.4]),
    time_saved_s: range(9000, [0, 18_000]),
    time_lost_s: range(27_000, [21_000, 33_000]),
  },
};

it("shows each number's range once the averaged runs are in (#476)", () => {
  useComparisonStore.setState({ averaged: { status: "ready", comparison: AVERAGED } });
  renderBoard(MCGILL_SUMMARY);
  expect(screen.getByText("range −2 to +7 connections")).toBeDefined();
  // 18,000 s = 300 min; 21,000 to 33,000 s = 350 to 550 min
  expect(screen.getByText("range 0 to 300 passenger-minutes")).toBeDefined();
  expect(screen.getByText("range 350 to 550 passenger-minutes")).toBeDefined();
  expect(screen.getByText("Ranges are 90% confidence ranges from 10 paired runs with different seeds."))
    .toBeDefined();
});

it("shows no range from an API that sends none", () => {
  useComparisonStore.setState({ averaged: { status: "ready", comparison: { ...AVERAGED, summaryRanges: undefined } } });
  renderBoard(MCGILL_SUMMARY);
  expect(screen.queryByText(/^range /)).toBeNull();
  expect(screen.getByText(/Run the average below/)).toBeDefined();
});

it("recommends a max hold on a click and shows the best net (#476)", () => {
  const recommendMaxHold = vi.fn(async () => undefined);
  useComparisonStore.setState({ recommendMaxHold });
  renderBoard(MCGILL_SUMMARY);
  fireEvent.click(screen.getByRole("button", { name: "Recommend a max hold" }));
  expect(recommendMaxHold).toHaveBeenCalledOnce();

  cleanup();
  useComparisonStore.setState({
    recommendation: { status: "ready", result: { seed: 42, recommended_s: 30, net_s: 150, recorded: true } },
  });
  renderBoard(MCGILL_SUMMARY);
  // 150 s rounds to 3 passenger-minutes; one seed, so the text says it can change
  expect(screen.getByText(/Recommended max hold: 30 s, net \+3 passenger-minutes .*from 5 s to 1 min 30 s, seed 42; another seed may give a different answer/))
    .toBeDefined();
});

it("says holding is not worth it when no max hold nets above zero", () => {
  useComparisonStore.setState({
    recommendation: { status: "ready", result: { seed: 42, recommended_s: null, net_s: null, recorded: true } },
  });
  renderBoard(MCGILL_SUMMARY);
  expect(screen.getByText(/^Holding is not worth it for these settings: no max hold saved more time than it cost/))
    .toBeDefined();
});

it("offers no recommendation for the Coordinated strategy", () => {
  useComparisonStore.setState({ settings: { ...DEFAULT_RUN_SETTINGS, strategy: "rolling_horizon" } });
  renderBoard(MCGILL_SUMMARY);
  expect((screen.getByRole("button", { name: "Recommend a max hold" }) as HTMLButtonElement).disabled).toBe(true);
  expect(screen.getByText(/not available for the Coordinated strategy/)).toBeDefined();
});

it("offers no recommendation for a full day or when no value had a time lost", () => {
  useComparisonStore.setState({ settings: { ...DEFAULT_RUN_SETTINGS, run_length: "full_day" } });
  renderBoard(MCGILL_SUMMARY);
  expect((screen.getByRole("button", { name: "Recommend a max hold" }) as HTMLButtonElement).disabled).toBe(true);
  expect(screen.getByText("The recommendation is only available for one-hour runs.")).toBeDefined();

  cleanup();
  useComparisonStore.setState({
    recommendation: { status: "ready", result: { seed: 42, recommended_s: null, net_s: null, recorded: false } },
  });
  renderBoard(MCGILL_SUMMARY);
  expect(screen.getByText("No max hold had a recorded time lost, so none can be recommended.")).toBeDefined();
});
