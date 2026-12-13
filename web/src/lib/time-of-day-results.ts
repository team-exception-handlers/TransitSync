// AI contribution: 50% or more AI-generated
/**
 * Parse the service periods delivered by GET /simulation/runs/{run_id}/results.
 * The endpoint controls the cutoffs and supplies them in service-day seconds.
 * The frontend supplies readable names for the stable band IDs.
 */
import type { StationViewData } from "../types/stationView";
import { formatTime } from "./time";
import { checkPassengerMetrics } from "./validateStationView";

export const BAND_LABELS = {
  early: "Early morning", am: "Morning", midday: "Midday",
  pm: "Afternoon", evening: "Evening", late: "Late night",
} as const;

/** Inclusive start and exclusive end. A null end extends to the end of service. */
export interface TimeOfDayBand {
  band: keyof typeof BAND_LABELS;
  start_clock_s: number;
  end_clock_s: number | null;
  passenger_metrics: NonNullable<StationViewData["passenger_metrics"]>;
}

/** Complete run window and ordered periods, including periods with no outcomes. */
export interface TimeOfDayResults {
  start_clock_s: number;
  end_clock_s: number;
  bands: TimeOfDayBand[];
}

const BAND_ORDER = Object.keys(BAND_LABELS);
const SECONDS_PER_DAY = 86400;
const isTime = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0;

/**
 * Check the unfiltered list for complete, consecutive periods. The last one
 * has an open end so a service day may continue after midnight.
 */
function parseBands(value: unknown): TimeOfDayBand[] {
  if (!Array.isArray(value) || value.length !== BAND_ORDER.length) {
    throw new TypeError("Run results must contain every time band");
  }
  const bands = value as TimeOfDayBand[];
  let expectedStart = 0;
  for (const [index, band] of bands.entries()) {
    const last = index === bands.length - 1;
    if (!band || band.band !== BAND_ORDER[index] || band.start_clock_s !== expectedStart) {
      throw new TypeError("Invalid time band order or start");
    }
    const end = band.end_clock_s;
    if (last ? end !== null : !isTime(end) || end <= expectedStart) {
      throw new TypeError("Invalid time band end");
    }
    if (band.passenger_metrics === undefined) throw new TypeError("Missing band metrics");
    checkPassengerMetrics(band.passenger_metrics);
    expectedStart = end ?? expectedStart;
  }
  return bands;
}

/**
 * Confirm the response belongs to the requested run and derive its absolute
 * end time. The view uses the resulting window to label partial periods.
 */
export function parseTimeOfDayResults(value: unknown, runId: string): TimeOfDayResults {
  if (typeof value !== "object" || value === null) throw new TypeError("Invalid run results");
  const body = value as Record<string, unknown>;
  const start = body.start_clock_s;
  const duration = body.duration_s;
  if (body.run_id !== runId || !isTime(start) || !isTime(duration) || duration === 0) {
    throw new TypeError("Invalid run ID or time window");
  }
  const end = start + duration;
  if (!isTime(end) || end <= start) throw new TypeError("Invalid run end");
  return { start_clock_s: start, end_clock_s: end, bands: parseBands(body.time_of_day_metrics) };
}

/** Midnight rolls the display clock forward without resetting the service day. */
export function formatServiceClock(seconds: number): string {
  const clock = formatTime(seconds, 0).slice(0, 5);
  const days = Math.floor(seconds / SECONDS_PER_DAY);
  return days > 0 ? `${clock} (+${days}d)` : clock;
}
