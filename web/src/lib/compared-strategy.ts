// AI contribution: 50% or more AI-generated
/**
 * Which holding strategy Compare runs against No holding (US-6.2, #277).
 *
 * Compare repeats the last run's settings and only swaps the strategy, so the
 * demand, seed and limits stay the ones the user ran. The choice is settled
 * here, before a request is built, so two ways of choosing the same strategy
 * give the same request and the pair on screen is reused.
 */
import type { RunSettings, StrategyName } from "../types/run-settings";
import { STRATEGY_OPTIONS, type StrategyOption } from "./run-settings";

// Every strategy but the baseline, which is always the other side
export const HOLDING_STRATEGIES: readonly StrategyOption[] =
  STRATEGY_OPTIONS.filter((option) => option.name !== "no_control");

// Shown, but turned off: even one hour of Coordinated takes longer than the API allows
export const UNAVAILABLE_STRATEGIES: Readonly<Partial<Record<StrategyName, string>>> = {
  rolling_horizon: "Not available here: it takes too long to compare.",
};

// The same stand-in as DEFAULT_HOLDING_STRATEGY in api/simulation_comparison.py
const FALLBACK_STRATEGY: StrategyName = "connection_protection";

const canCompare = (name: StrategyName) =>
  name !== "no_control" && !(name in UNAVAILABLE_STRATEGIES);

/**
 * `lastRun` with the strategy to compare: the user's pick, else the last run's
 * own strategy, else Connection protection when that one cannot be compared.
 */
export function comparedSettings(lastRun: RunSettings, picked: StrategyName | null): RunSettings {
  const wanted = picked ?? lastRun.strategy;
  return { ...lastRun, strategy: canCompare(wanted) ? wanted : FALLBACK_STRATEGY };
}

// The last run's holding strategy when Compare had to replace it, else null. No
// control is not one: it is always the other side, so nothing was swapped out
export function replacedStrategy(lastRun: RunSettings, picked: StrategyName | null): StrategyName | null {
  return picked === null && lastRun.strategy in UNAVAILABLE_STRATEGIES ? lastRun.strategy : null;
}
