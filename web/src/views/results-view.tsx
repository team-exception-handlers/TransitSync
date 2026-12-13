// AI contribution: 50% or more AI-generated
/**
 * Results screen: delay, completed transfers and statistics by time of day.
 * Cached results follow the displayed run ID independently of playback.
 */
import { useEffect } from "react";
import { ConnectionHistogram } from "../components/connection-histogram";
import { useConnectionDistributionStore } from "../store/use-connection-distribution-store";

import { DelayChart } from "../components/DelayChart";
import { ExportControl } from "../components/ExportControl";
import { TimeOfDayChart } from "../components/time-of-day-chart";
import { usePlaybackStore } from "../store/usePlaybackStore";

/**
 * Show results for the displayed simulation run and cancel requests on navigation.
 */
export function ResultsView() {
  // Only simulator output carries a time series; the bundled mocks do not.
  const hasTimeSeries = usePlaybackStore((state) => Boolean(state.data?.time_series));
  const runId = usePlaybackStore((state) => state.data?.run_id);
  const distribution = useConnectionDistributionStore();

  useEffect(() => {
    if (!runId) return;
    const controller = new AbortController();
    void useConnectionDistributionStore.getState().load(runId, controller.signal);
    return () => controller.abort();
  }, [runId]);

  // Hide a previous run immediately, including before the loading effect runs.
  const currentResults = distribution.runId === runId ? distribution : null;
  return (
    <>
      <h1 className="view-title">Results</h1>
      {hasTimeSeries ? (
        <>
          <ExportControl />
          <DelayChart />
        </>
      ) : (
        <p className="panel view-message">
          Results appear here once a simulation run is loaded. Run a scenario
          from Scenario setup to see passenger delay over time.
        </p>
      )}
      {runId && (
        <>
          {currentResults?.data ? (
            <ConnectionHistogram data={currentResults.data} />
          ) : (
            <p className="panel view-message">
              {currentResults?.error ?? "Loading connection times…"}
            </p>
          )}
          {currentResults?.timeOfDay ? <TimeOfDayChart key={runId} data={currentResults.timeOfDay} /> : (
            <p className="panel view-message">
              {currentResults?.timeOfDayError ?? "Loading time-of-day results…"}
            </p>
          )}
        </>
      )}
    </>
  );
}
