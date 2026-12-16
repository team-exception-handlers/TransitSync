// AI contribution: 50% or more AI-generated
// A loaded Compare pair for tests of the averaged runs (#276), which ignore its numbers
import { stationViewData } from "../../src/data/station-view-data";
import type { SimulationComparison } from "../../src/lib/simulation-api";

export const COMPARISON_PAIR: SimulationComparison = {
  holding: stationViewData, noHolding: stationViewData, holdingStrategy: "connection_protection",
  startingConditions: { serviceDate: "2026-10-05", masterSeed: 42, duration_s: 600 },
  passengerSplit: {
    better_off: 0, worse_off: 0, unaffected: 0, not_compared: 0, left_in_one_run: 0,
    unaffected_threshold_s: 30, total_time_saved_s: 0, total_time_lost_s: 0,
    average_time_saved_s: null, average_time_lost_s: null,
  },
  timeToDepart: null,
};
