// AI contribution: 50% or more AI-generated
/**
 * Results screen: connection outcomes at the playhead, plus charts for the full run.
 * One cached run request supplies the histogram and final passenger totals.
 */
import { useEffect } from "react";
import { ConnectionHistogram } from "../components/connection-histogram";
import { DelayChart } from "../components/DelayChart";
import { ExportControl } from "../components/ExportControl";
import { PassengerMetricsPanel } from "../components/passenger-metrics-panel";
import { PlaybackControls } from "../components/playback-controls";
import { PlaybackTimeline } from "../components/PlaybackTimeline";
import { SpeedSelector } from "../components/speed-selector";
import { useConnectionDistributionStore } from "../store/use-connection-distribution-store";
import { usePlaybackStore } from "../store/usePlaybackStore";

/**
 * Show the selected run and let users play or seek through its outcomes here.
 * Cancel the cached results request when the run changes or the view closes.
 */
export function ResultsView() {
  const run = usePlaybackStore((state) => state.data);
  const runId = run?.run_id;
  const results = useConnectionDistributionStore();

  useEffect(() => {
    if (!runId) return;
    const controller = new AbortController();
    void useConnectionDistributionStore.getState().load(runId, controller.signal);
    return () => controller.abort();
  }, [runId]);

  // Key the response to the visible run even before the loading effect runs.
  const currentResults = results.runId === runId ? results : null;
  const finalMetrics = currentResults?.passengerMetrics;
  // The API cache can evict this run while the browser still has its playback data.
  // Keep showing those observations even if the cached Results request fails.
  const hasPassengerResults = Boolean(run?.passenger_outcomes || run?.passenger_metrics || finalMetrics);
  return (
    <>
      <h1 className="view-title">Results</h1>
      {run && hasPassengerResults && (
        <>
          <section className="panel playback-region" aria-label="Results playback">
            <PlaybackControls />
            <PlaybackTimeline />
            <SpeedSelector />
          </section>
          <PassengerMetricsPanel run={run} finalMetrics={finalMetrics} />
        </>
      )}
      {/* The charts describe the completed run, independently of the playhead. */}
      {run?.time_series ? (
        <>
          <ExportControl />
          <DelayChart />
        </>
      ) : !hasPassengerResults && (
        <p className="panel view-message">
          Results appear here once a simulation run is loaded. Run a scenario
          from Scenario setup to see passenger delay over time.
        </p>
      )}
      {runId && currentResults?.data && <ConnectionHistogram data={currentResults.data} />}
      {runId && !currentResults?.data && (
        <p className="panel view-message">
          {currentResults?.error ?? "Loading connection times…"}
        </p>
      )}
    </>
  );
}
