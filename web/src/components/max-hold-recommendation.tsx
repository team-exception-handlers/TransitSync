// AI contribution: 50% or more AI-generated
/**
 * The summary board's max hold recommendation (US-12.1, #476): a button that
 * tries every allowed max hold on the pair shown, then the value with the best
 * net passenger-seconds. Like the averaged runs, it only starts on a click.
 */
import { formatDuration } from "../lib/comparison-stats";
import { MAX_HOLD_RANGE } from "../lib/run-settings";
import { passengerMinutes } from "../lib/simulation-summary";
import { useComparisonStore } from "../store/use-comparison-store";

const SWEEP = `${formatDuration(MAX_HOLD_RANGE.min)} to ${formatDuration(MAX_HOLD_RANGE.max)}`;

/** "+12 passenger-minutes" or "−3 passenger-minutes". */
const signedMinutes = (seconds: number) =>
  `${seconds < 0 ? "−" : "+"}${passengerMinutes(Math.abs(seconds))}`;

export function MaxHoldRecommendationPanel() {
  const { recommendation, settings, recommendMaxHold } = useComparisonStore();
  if (recommendation.status === "ready") {
    const { recommended_s, net_s, seed } = recommendation.result;
    return (
      <p className="summary-recommendation">
        {recommended_s === null || net_s === null
          ? "No max hold had a recorded time lost, so none can be recommended."
          : `Recommended max hold: ${formatDuration(recommended_s)}, net ${signedMinutes(net_s)} `
            + `(time saved minus time lost, one run per value from ${SWEEP}, seed ${seed}).`}
      </p>
    );
  }
  const isLoading = recommendation.status === "loading";
  // 18 full days go over the API's limit for one request
  const unavailable = settings?.run_length === "full_day"
    ? "The recommendation is only available for one-hour runs." : null;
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
