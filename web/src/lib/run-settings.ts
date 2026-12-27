// AI contribution: 50% or more AI-generated
/**
 * Single source of truth for the run settings panel: the strategy list, each
 * control's range, the backend defaults, and the request body builder.
 *
 * The limits copy api/simulation_run.py (SimulationRunRequest). The five
 * scenario parameters copy PARAMETER_RANGES in simulator/scenario_parameters.py,
 * and their defaults copy ScenarioParameters and the default maximum hold;
 * tests/simulator/test_web_parameter_ranges.py fails if either drifts. Keeping
 * them here, next to the builder, means the sliders, the store and the request
 * can never disagree about what the API accepts.
 */
import type {
  DisruptionPreset,
  RunLength,
  RunRequestBody,
  RunSettings,
  StrategyName,
} from "../types/run-settings";

/** One strategy as shown on a radio card. */
export interface StrategyOption {
  name: StrategyName;
  label: string;
  description: string;
}

// Order follows the Scenario setup mockup. "Coordinated" is the mockup's name
// for the backend's rolling_horizon strategy.
export const STRATEGY_OPTIONS: readonly StrategyOption[] = [
  { name: "no_control", label: "No control",
    description: "Trains always leave on schedule. The baseline." },
  { name: "schedule_based", label: "Schedule-based holding",
    description: "Hold only trains running early." },
  { name: "headway_regulation", label: "Headway regulation",
    description: "Hold to keep even gaps between trains." },
  { name: "connection_protection", label: "Connection protection",
    description: "Hold when time saved for transfers beats time lost, up to the maximum." },
  { name: "rolling_horizon", label: "Coordinated",
    description: "Plans holds ahead over the upcoming stops instead of one train at a time." },
  { name: "adaptive", label: "Adaptive",
    description: "Protects connections, and switches to headway regulation when service is too irregular." },
];

/** Run length choices (#450); the API runs one hour when none is sent. */
export const RUN_LENGTHS: readonly RunLength[] = ["one_hour", "full_day"];

/** Inclusive slider range; values are kept on multiples of `step`. */
export interface SettingRange {
  min: number;
  max: number;
  step: number;
}

// The API requires 0 < max_hold_time <= 90 in multiples of 5, so 5 is the
// smallest value a user can pick (#366: a 300 s metro hold is unrealistic).
export const MAX_HOLD_RANGE: SettingRange = { min: 5, max: 90, step: 5 };

// The API only requires threshold >= 0. The upper end is a UI choice: a mean
// deviation of 1 means gaps are off by a whole headway on average.
export const THRESHOLD_RANGE: SettingRange = { min: 0, max: 1, step: 0.05 };

// The API accepts 0 <= error_magnitude <= 3; one decimal is enough for a demo.
export const ERROR_MAGNITUDE_RANGE: SettingRange = { min: 0, max: 3, step: 0.1 };

/** User-facing preset choices for disruption injection. */
export const DISRUPTION_PRESETS: readonly DisruptionPreset[] = [
  "none",
  "platform_delay",
  "line_suspension",
  "uneven_headways",
];
export const DISRUPTION_TIME_RANGE: SettingRange = { min: 0, max: 3300, step: 30 };
export const DISRUPTION_MAGNITUDE_RANGE: SettingRange = { min: 30, max: 600, step: 30 };
/** The uneven-headways preset uses coefficient of variation, not seconds. */
export const HEADWAY_IRREGULARITY_RANGE: SettingRange = { min: 0.05, max: 1, step: 0.05 };
export const DEFAULT_DISRUPTION_MAGNITUDES: Readonly<Record<DisruptionPreset, number>> = {
  none: 60,
  platform_delay: 60,
  line_suspension: 60,
  uneven_headways: 0.3,
};

// Scenario parameters (#258). Each line is read by the Python drift test, so
// keep the `{ min: n, max: n, step: n }` form.
export const TRANSFER_VOLUME_RANGE: SettingRange = { min: 0, max: 200, step: 1 };
export const TRAIN_HEADWAY_RANGE: SettingRange = { min: 120, max: 600, step: 30 };
export const ONBOARD_LOAD_RANGE: SettingRange = { min: 0, max: 800, step: 10 };
export const WALKING_TIME_RANGE: SettingRange = { min: 45, max: 600, step: 5 };

// Starting value of the train frequency slider once "Timetable" is turned off:
// the 07:00 Green line gap at McGill.
export const DEFAULT_CUSTOM_HEADWAY_S = 180;

/** Backend defaults, plus the panel's starting threshold for Adaptive. */
export const DEFAULT_RUN_SETTINGS: RunSettings = {
  strategy: "no_control",
  max_hold_time: 60,
  irregularity_threshold: 0.25,
  error_magnitude: 1,
  preset: null,
  transfer_volume: 60,
  train_headway_s: null,
  onboard_load: 300,
  walking_mean_s: 120,
  disruption_enabled: false,
  disruption_preset: "none",
  disruption_time_s: 120,
  disruption_magnitude: 60,
  master_seed: null,
  run_length: "one_hour",
};

/**
 * Bring `value` into `range` and onto the nearest step, so the store never
 * holds a number the API would reject. A non-finite value (NaN from an empty
 * input) returns `fallback`, the value the control already had.
 */
export function snapToRange(value: number, range: SettingRange, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  const clamped = Math.min(range.max, Math.max(range.min, value));
  const snapped = range.min + Math.round((clamped - range.min) / range.step) * range.step;
  // Two decimals removes binary noise such as 0.15000000000000002.
  return Number(Math.min(range.max, snapped).toFixed(2));
}

/** True when `value` is one of the registered strategy names. */
export function isStrategyName(value: unknown): value is StrategyName {
  return STRATEGY_OPTIONS.some((option) => option.name === value);
}

/**
 * Apply `patch` to `current`, normalising every number. An unknown strategy
 * name is ignored so the panel can never request an unregistered strategy.
 */
export function applyRunSettings(current: RunSettings, patch: Partial<RunSettings>): RunSettings {
  const merged = { ...current, ...patch };
  const disruptionPreset = DISRUPTION_PRESETS.includes(
    merged.disruption_preset as DisruptionPreset,
  )
    ? merged.disruption_preset
    : current.disruption_preset;
  const presetChanged = disruptionPreset !== current.disruption_preset;
  const magnitudeRange = disruptionPreset === "uneven_headways"
    ? HEADWAY_IRREGULARITY_RANGE
    : DISRUPTION_MAGNITUDE_RANGE;
  const magnitudeValue = presetChanged && patch.disruption_magnitude === undefined
    ? DEFAULT_DISRUPTION_MAGNITUDES[disruptionPreset]
    : merged.disruption_magnitude ?? DEFAULT_DISRUPTION_MAGNITUDES[disruptionPreset];
  return {
    strategy: isStrategyName(merged.strategy) ? merged.strategy : current.strategy,
    max_hold_time: snapToRange(merged.max_hold_time, MAX_HOLD_RANGE, current.max_hold_time),
    irregularity_threshold: snapToRange(
      merged.irregularity_threshold, THRESHOLD_RANGE, current.irregularity_threshold),
    error_magnitude: snapToRange(
      merged.error_magnitude, ERROR_MAGNITUDE_RANGE, current.error_magnitude),
    // A preset is a name or null (the picker only offers names the API listed).
    preset: typeof merged.preset === "string" || merged.preset === null
      ? merged.preset
      : current.preset,
    transfer_volume: snapToRange(
      merged.transfer_volume, TRANSFER_VOLUME_RANGE, current.transfer_volume),
    // null keeps the timetable, so it is a value, not a missing one.
    train_headway_s: merged.train_headway_s === null
      ? null
      : snapToRange(merged.train_headway_s, TRAIN_HEADWAY_RANGE,
        current.train_headway_s ?? DEFAULT_CUSTOM_HEADWAY_S),
    onboard_load: snapToRange(merged.onboard_load, ONBOARD_LOAD_RANGE, current.onboard_load),
    walking_mean_s: snapToRange(merged.walking_mean_s, WALKING_TIME_RANGE, current.walking_mean_s),
    // An unknown preset or a non-boolean toggle keeps the current value.
    disruption_preset: disruptionPreset,
    disruption_time_s: snapToRange(
      merged.disruption_time_s, DISRUPTION_TIME_RANGE, current.disruption_time_s),
    disruption_magnitude: snapToRange(
      magnitudeValue, magnitudeRange, current.disruption_magnitude
        ?? DEFAULT_DISRUPTION_MAGNITUDES[disruptionPreset]),
    disruption_enabled: merged.disruption_preset === "platform_delay"
      || (typeof merged.disruption_enabled === "boolean"
        && merged.disruption_enabled),
    // Not editable from the panel (#438); carried through unchanged.
    master_seed: current.master_seed ?? null,
    run_length: RUN_LENGTHS.includes(merged.run_length) ? merged.run_length : current.run_length,
  };
}

/** Label of a strategy as shown on its card; the raw name if it is unknown. */
export function strategyLabel(name: string): string {
  return STRATEGY_OPTIONS.find((option) => option.name === name)?.label ?? name;
}

/** "One hour" or "Full day", for the run length buttons and the run summary. */
export function formatRunLength(value: RunLength): string {
  return value === "full_day" ? "Full day" : "One hour";
}

/** A duration in whole seconds with its unit, for example "45 s". */
export function formatSeconds(value: number): string {
  return `${value} s`;
}

/** Format the headway coefficient of variation as a unitless value. */
export function formatHeadwayIrregularity(value: number): string {
  return `${value.toFixed(2)} CV`;
}

/** The dimensionless threshold with two decimals, for example "0.25". */
export function formatThreshold(value: number): string {
  return value.toFixed(2);
}

/**
 * Error magnitude with one decimal. Zero is labelled as the upper bound: with
 * no prediction error the strategy has perfect information, so its result is
 * the best that strategy can do (#183).
 */
export function formatErrorMagnitude(value: number): string {
  const text = value.toFixed(1);
  return value === 0 ? `${text} · upper bound (perfect information)` : text;
}

/** A passenger count with its unit, for example "60 passengers". */
export function formatPassengers(value: number): string {
  return `${value} passengers`;
}

/** Train frequency as shown: the headway, or "Timetable" when it is null. */
export function formatHeadway(value: number | null): string {
  return value === null ? "Timetable" : `every ${value} s`;
}

/**
 * Check one typed value against its range before it may reach the store
 * (#256). Returns null when the value is usable, otherwise a sentence that
 * names the setting, so the error can be shown next to it and in the list
 * above the Run button.
 */
export function validateSetting(label: string, value: number, range: SettingRange): string | null {
  if (!Number.isFinite(value)) return `${label}: enter a number`;
  if (value < range.min || value > range.max) {
    return `${label}: must be between ${range.min} and ${range.max}`;
  }
  // Same tolerance as the backend's ParameterRange.contains, so 0.1 steps
  // are not rejected for binary rounding.
  const steps = (value - range.min) / range.step;
  if (Math.abs(steps - Math.round(steps)) > 1e-9) {
    return `${label}: must be in steps of ${range.step}`;
  }
  return null;
}

/** "On" or "Off" for the disruption toggle and the run summary. */
export function formatToggle(enabled: boolean): string {
  return enabled ? "On" : "Off";
}

/**
 * Build the exact JSON body for `POST /simulation/run`.
 *
 * `irregularity_threshold` is required for Adaptive and must be left out for
 * every other strategy: the API answers 422 if the key is present at all, even
 * as null, so it is added conditionally rather than set to undefined.
 */
export function buildRunRequest(connectionId: string, settings: RunSettings): RunRequestBody {
  const body: RunRequestBody = {
    connection_id: connectionId,
    strategy: settings.strategy,
    max_hold_time: settings.max_hold_time,
    error_magnitude: settings.error_magnitude,
    transfer_volume: settings.transfer_volume,
    onboard_load: settings.onboard_load,
    walking_mean_s: settings.walking_mean_s,
    disruption_enabled: settings.disruption_enabled,
    disruption_preset: settings.disruption_preset ?? "none",
    disruption_time_s: settings.disruption_time_s ?? 120,
    disruption_magnitude: settings.disruption_magnitude ?? 60,
  };
  if (settings.strategy === "adaptive") {
    body.irregularity_threshold = settings.irregularity_threshold;
  }
  // Left out when unset: the API then keeps the timetable or the default file.
  if (settings.train_headway_s !== null) body.train_headway_s = settings.train_headway_s;
  if (settings.preset !== null) body.preset = settings.preset;
  if (settings.master_seed != null) body.master_seed = settings.master_seed;
  // One hour is the API default, so a one-hour body stays as it was before #450
  if (settings.run_length === "full_day") body.run_length = settings.run_length;
  return body;
}
