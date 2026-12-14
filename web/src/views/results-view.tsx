// AI contribution: 50% or more AI-generated
/**
 * Show connection outcomes at the playhead and charts for the completed run.
 * Playback data supplies the passenger totals and the delay series.
 * The histogram and time-band chart share the cached results request.
 */
import { useEffect } from "react";
import { ConnectionHistogram } from "../components/connection-histogram";
import { DelayChart } from "../components/delay-chart";
import { ExportControl } from "../components/export-control";
import { PassengerMetricsPanel } from "../components/passenger-metrics-panel";
import { PlaybackControls } from "../components/playback-controls";
import { PlaybackTimeline } from "../components/playback-timeline";
import { SpeedSelector } from "../components/speed-selector";
import { TimeOfDayChart } from "../components/time-of-day-chart";
import { useConnectionDistributionStore } from "../store/use-connection-distribution-store";
import { usePlaybackStore } from "../store/use-playback-store";

/**
 * Show the selected run and let users play or seek through its outcomes here.
 * Cancel the cached results request when the run changes or the view closes.
 */
export function ResultsView() {
  const run = usePlaybackStore((state) => state.data);
  const runId = run?.run_id;
  const results = useConnectionDistributionStore();

  // Cached charts also work for runs without per-passenger playback data.
  useEffect(() => {
    if (!runId) return;
    const controller = new AbortController();
    void useConnectionDistributionStore.getState().load(runId, controller.signal);
    return () => controller.abort();
  }, [runId]);

  // Key the response to the visible run even before the loading effect runs.
  const currentResults = results.runId === runId ? results : null;
  // Playback keeps its outcomes and totals even if the API evicts the cached histogram.
  const hasPassengerResults = Boolean(run?.passenger_outcomes || run?.passenger_metrics);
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
          <PassengerMetricsPanel run={run} />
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
      {runId && (
        currentResults?.timeOfDay ? (
          <TimeOfDayChart key={runId} data={currentResults.timeOfDay} />
        ) : (
          <p className="panel view-message">
            {currentResults?.timeOfDayError ?? "Loading time-of-day results…"}
          </p>
        )
      )}
    </>
  );
}
