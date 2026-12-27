// AI contribution: 50% or more AI-generated
// @vitest-environment jsdom
/** The US-12.1 summary board: headline, saved against lost, holds and conditions. */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";

import { ILLUSTRATIVE_LIMITS_TEXT } from "../../src/components/illustrative-limits-notice";
import { SummaryBoard } from "../../src/components/summary-board";
import { stationViewData } from "../../src/data/station-view-data";
import type { SimulationSummary } from "../../src/lib/simulation-summary";
import { MCGILL_SUMMARY, NO_HOLD_SUMMARY } from "../fixtures/simulation-summary";

afterEach(cleanup);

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
  expect(screen.getByText(/no confidence range yet/)).toBeDefined();
});

it("warns under the results that the hold limits are illustrative (#367)", () => {
  renderBoard(MCGILL_SUMMARY);
  expect(screen.getByRole("note").textContent).toBe(ILLUSTRATIVE_LIMITS_TEXT);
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
