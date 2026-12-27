// AI contribution: 50% or more AI-generated
/**
 * The maximum hold recommended for the pair on Compare (US-12.1, #476), from
 * `/simulation/max-hold-recommendation`: one holding run per allowed max hold,
 * each with its net passenger-seconds (time saved minus time lost).
 */
import type { RunSettings } from "../types/run-settings";
import { requestRun, type RunSimulationOptions } from "./simulation-api";

export interface MaxHoldRecommendation {
  seed: number;
  // Null when no value nets more than not holding (0)
  recommended_s: number | null;
  // Net passenger-seconds of the recommended value, null with it
  net_s: number | null;
  // False when no value had a recorded time lost, so no net is known at all
  recorded: boolean;
}

type Fields = Record<string, unknown>;

const isNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

/** Throws unless the recommended value is one of the points, with its net. */
export function parseMaxHoldRecommendation(value: unknown): MaxHoldRecommendation {
  const { seed, recommended_s, points } = (typeof value === "object" && value !== null ? value : {}) as Fields;
  if (!Number.isSafeInteger(seed) || !Array.isArray(points)) {
    throw new TypeError("Invalid max hold recommendation");
  }
  const recorded = (points as Fields[]).some((point) => isNumber(point.net_s));
  if (recommended_s === null) return { seed: seed as number, recommended_s: null, net_s: null, recorded };
  const best = (points as Fields[]).find((point) => point.max_hold_time_s === recommended_s);
  if (!isNumber(recommended_s) || !isNumber(best?.net_s)) {
    throw new TypeError("Invalid max hold recommendation");
  }
  return { seed: seed as number, recommended_s, net_s: best.net_s, recorded };
}

/** Run the sweep for these settings; throws the same errors as `runSimulation`. */
export function requestMaxHoldRecommendation(
  connectionId: string,
  settings: RunSettings,
  options: RunSimulationOptions,
): Promise<MaxHoldRecommendation> {
  return requestRun("/simulation/max-hold-recommendation", connectionId, settings, options,
    parseMaxHoldRecommendation);
}
