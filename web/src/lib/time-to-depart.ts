// AI contribution: 50% or more AI-generated
/**
 * The `time_to_depart` of a `/simulation/comparison` response (US-6.2, #278):
 * each run's average seconds from getting off the feeder to leaving on the
 * connecting train. The API works it out, with the code the averaged runs use,
 * so the two Compare tabs always measure the same thing.
 */
export interface TimeToDepartMeans {
  holding_mean_s: number;
  no_holding_mean_s: number;
}

// Passengers in the split's three groups, who are the ones both averages cover
export const comparedPassengers = (
  split: Readonly<{ better_off: number; worse_off: number; unaffected: number }>,
) => split.better_off + split.worse_off + split.unaffected;

// Throws unless the averages are numbers, or null exactly when nobody was compared
export function parseTimeToDepart(value: unknown, compared: number): TimeToDepartMeans | null {
  if (value === null && compared === 0) return null;
  const means = (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>;
  const valid = compared > 0
    && Number.isFinite(means.holding_mean_s) && Number.isFinite(means.no_holding_mean_s);
  if (!valid) throw new TypeError("Invalid comparison time to depart");
  return means as unknown as TimeToDepartMeans;
}
