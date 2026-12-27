// AI contribution: 50% or more AI-generated
/**
 * The summary board's max hold recommendation (US-12.1, #476): a button that
 * tries every allowed max hold on the pair shown, then the value with the best
 * net passenger-seconds, or says holding is not worth it when no value nets
 * more than not holding. Like the averaged runs, it only starts on a click.
 */
import { formatDuration } from "../lib/comparison-stats";
import { MAX_HOLD_RANGE } from "../lib/run-settings";
import type { MaxHoldRecommendation } from "../lib/max-hold-recommendation";
import { passengerMinutes } from "../lib/simulation-summary";
import { useComparisonStore } from "../store/use-comparison-store";
import type { RunSettings } from "../types/run-settings";

const SWEEP = `${formatDuration(MAX_HOLD_RANGE.min)} to ${formatDuration(MAX_HOLD_RANGE.max)}`;

/** "+12 passenger-minutes" or "−3 passenger-minutes". */
const signedMinutes = (seconds: number) =>
  `${seconds < 0 ? "−" : "+"}${passengerMinutes(Math.abs(seconds))}`;

/** The sentence for a finished sweep: a value, holding not worth it, or no data. */
function describe({ recommended_s, net_s, seed, recorded }: MaxHoldRecommendation): string {
  // The averaged ranges use 10 seeds; this sweep uses one, so say it can change
  const basis = `one run per value from ${SWEEP}, seed ${seed}; another seed may give a different answer`;
  if (!recorded) return "No max hold had a recorded time lost, so none can be recommended.";
  if (recommended_s === null || net_s === null) {
    return `Holding is not worth it for these settings: no max hold saved more time than it cost (${basis}).`;
  }
  return `Recommended max hold: ${formatDuration(recommended_s)}, net ${signedMinutes(net_s)} `
    + `(time saved minus time lost, ${basis}).`;
}

/** Why the sweep cannot run for these settings, or null when it can. */
function unavailableReason(settings: RunSettings | null): string | null {
  // 18 full days go over the API's limit for one request
  if (settings?.run_length === "full_day") return "The recommendation is only available for one-hour runs.";
  // Coordinated runs take up to a minute each, too slow for 19 in one request
  if (settings?.strategy === "rolling_horizon") {
    return "The recommendation is not available for the Coordinated strategy, whose runs are too slow to try every max hold.";
  }
  return null;
}

export function MaxHoldRecommendationPanel() {
  const { recommendation, settings, recommendMaxHold } = useComparisonStore();
  if (recommendation.status === "ready") {
    return <p className="summary-recommendation">{describe(recommendation.result)}</p>;
  }
  const isLoading = recommendation.status === "loading";
  const unavailable = unavailableReason(settings);
  return (
    <div className="summary-recommendation">
      <button type="button" className="playback-button" disabled={isLoading || unavailable !== null}
        onClick={() => void recommendMaxHold()}>
        {recommendation.status === "error" ? "Try again" : "Recommend a max hold"}
      </button>
      {/* Always present, so a screen reader announces the change */}
      <output>{isLoading ? `Trying every max hold from ${SWEEP}…` : unavailable}</output>
      {recommendation.status === "error" && <p role="alert">{recommendation.error}</p>}
    </div>
  );
}
