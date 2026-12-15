// AI contribution: 50% or more AI-generated
/**
 * The summary the API returned for McGill with a disruption and 120 transfers
 * per REM train (US-12.1): 803 against 726 connections, four holds.
 */
import type { SimulationSummary } from "../../src/lib/simulation-summary";

export const MCGILL_SUMMARY: SimulationSummary = {
  connections_made_holding: 803,
  connections_made_no_holding: 726,
  connections_gained: 77,
  connected_by_hold: 80,
  time_saved_s: 10350,
  time_lost_s: 27650,
  holds: { count: 4, typical_s: 15, longest_s: 45 },
};

/** The same pair under a strategy that never held a train. */
export const NO_HOLD_SUMMARY: SimulationSummary = {
  connections_made_holding: 726,
  connections_made_no_holding: 726,
  connections_gained: 0,
  connected_by_hold: 0,
  time_saved_s: 0,
  time_lost_s: 0,
  holds: { count: 0, typical_s: null, longest_s: null },
};
