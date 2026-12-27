// AI contribution: 50% or more AI-generated
/**
 * The `summary` of a `/simulation/comparison` response (US-12.1, #480):
 * connections made in each run, time saved against time lost in
 * passenger-seconds, and the hold lengths the strategy applied.
 */

export interface SimulationSummary {
  connections_made_holding: number;
  connections_made_no_holding: number;
  /** Holding minus no holding; negative when holding made things worse. */
  connections_gained: number;
  connected_by_hold: number;
  time_saved_s: number;
  /** Null when a held train's onboard load was not recorded. */
  time_lost_s: number | null;
  holds: { count: number; typical_s: number | null; longest_s: number | null };
}

const isCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

const isTime = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0;

/** Throw unless every count is whole, no time is negative and gained = holding - baseline. */
export function parseSimulationSummary(value: unknown): SimulationSummary {
  const body = (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>;
  const holds = (typeof body.holds === "object" && body.holds !== null ? body.holds : {}) as Record<string, unknown>;
  // Typical and longest are null exactly when the strategy never held
  const holdLengths = holds.count === 0
    ? holds.typical_s === null && holds.longest_s === null
    : isTime(holds.typical_s) && isTime(holds.longest_s) && holds.typical_s <= holds.longest_s;
  const valid = isCount(body.connections_made_holding)
    && isCount(body.connections_made_no_holding)
    && body.connections_gained === body.connections_made_holding - body.connections_made_no_holding
    && isCount(body.connected_by_hold)
    && isTime(body.time_saved_s)
    && (body.time_lost_s === null || isTime(body.time_lost_s))
    && isCount(holds.count) && holdLengths;
  if (!valid) throw new TypeError("Invalid comparison summary");
  return body as unknown as SimulationSummary;
}

/** Passenger-seconds as whole passenger-minutes, the unit the board shows. */
export const passengerMinutes = (seconds: number) =>
  `${Math.round(seconds / 60).toLocaleString("en-CA")} passenger-minutes`;

/** One headline number over paired replications (#476); the interval is null below two runs. */
export interface SummaryRange {
  mean: number | null;
  confidence_interval: readonly [number, number] | null;
  replications_used: number;
}

/** The board's ranges from `/simulation/paired-comparison`; time is in passenger-seconds. */
export interface SummaryRanges {
  connections_gained: SummaryRange;
  time_saved_s: SummaryRange;
  time_lost_s: SummaryRange;
}

const isNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

// A mean with no runs is null, and an interval needs a mean between its ends
function isRange(value: unknown): value is SummaryRange {
  const { mean, confidence_interval: range, replications_used: used } =
    (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>;
  if (!isCount(used) || (mean === null) !== (used === 0)) return false;
  if (range === null) return mean === null || isNumber(mean);
  return isNumber(mean) && Array.isArray(range) && range.length === 2 && range.every(isNumber)
    && range[0] <= mean && mean <= range[1];
}

/** Undefined from an API without ranges; throws when a range is malformed. */
export function parseSummaryRanges(value: unknown): SummaryRanges | undefined {
  if (value === undefined) return undefined;
  const body = (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>;
  if (![body.connections_gained, body.time_saved_s, body.time_lost_s].every(isRange)) {
    throw new TypeError("Invalid summary ranges");
  }
  return body as unknown as SummaryRanges;
}
