// AI contribution: 50% or more AI-generated
/**
 * How far holding is from no holding, as one number per Compare tab (US-6.2, #278).
 * Both tabs compare time to depart, so they cannot disagree about what is measured.
 *
 * Every difference is holding minus no holding, the sign of D_r in Mathematical
 * Foundations section 9, so below 0 means less time with holding. Only the
 * average over several runs can support a conclusion; one run cannot.
 */
import type { PassengerOutcome } from "../types/station-view";
import type { PairedDifference } from "./paired-comparison";

// One run's average time to depart, over the same passengers on both sides
export interface SingleRunDifference {
  holding_mean_s: number;
  no_holding_mean_s: number;
  difference_s: number;
  // Passengers in both runs who left in at least one of them
  passengers: number;
  // The rest: missing from a run, or still waiting at the end of both
  left_out: number;
}

const mean = (values: readonly number[]) =>
  values.reduce((total, value) => total + value, 0) / values.length;

/**
 * The same measure as the averaged runs, for one run of `duration_s` seconds;
 * the rules are those of `time_to_depart` in api/passenger_split.py. Time runs
 * from getting off the feeder without holding, in both runs, so time on a held
 * train or feeder counts against holding. The chart's transfer delay leaves it
 * out, and can make holding look faster when passengers really left later.
 */
export function singleRunDifference(
  holding: readonly PassengerOutcome[],
  noHolding: readonly PassengerOutcome[],
  duration_s: number,
): SingleRunDifference | null {
  const baseline = new Map(noHolding.map((outcome) => [outcome.passenger_id, outcome]));
  const times = holding.flatMap(({ passenger_id, departure_s }) => {
    const base = baseline.get(passenger_id);
    if (base === undefined || (departure_s === null && base.departure_s === null)) return [];
    // Someone still waiting leaves after the run end, so it stands in for their departure
    return [{
      held_s: (departure_s ?? duration_s) - base.alighting_s,
      base_s: (base.departure_s ?? duration_s) - base.alighting_s,
    }];
  });
  if (times.length === 0) return null;
  const everyone = new Set([...baseline.keys(), ...holding.map((outcome) => outcome.passenger_id)]);
  const holding_mean_s = mean(times.map((time) => time.held_s));
  const no_holding_mean_s = mean(times.map((time) => time.base_s));
  return {
    holding_mean_s,
    no_holding_mean_s,
    difference_s: holding_mean_s - no_holding_mean_s,
    passengers: times.length,
    left_out: everyone.size - times.length,
  };
}

/**
 * What the averaged runs show, in a few words. Section 10: there is evidence of
 * a difference only when its confidence range does not include zero.
 */
export function differenceConclusion(difference: PairedDifference | null): string {
  if (difference === null) return "No passengers to compare";
  if (difference.range_s === null) return "Too few runs to tell";
  const [lower_s, upper_s] = difference.range_s;
  if (upper_s < 0) return "Faster with holding";
  if (lower_s > 0) return "Slower with holding";
  // A range of exactly 0 to 0 is certain, unlike one that only contains zero
  if (lower_s === 0 && upper_s === 0) return "No difference in any run";
  return "No clear difference";
}
