// AI contribution: 50% or more AI-generated
/**
 * Show connection outcomes at the playhead and charts for the completed run.
 * Playback data supplies the passenger totals and the delay series.
 * The histogram and time-band chart share the cached results request.
 * The sensitivity chart follows the run's connection, because its sweep uses
 * that connection's default settings rather than this run's.
 */
import { useEffect, useState } from "react";
import { ConnectionHistogram } from "../components/connection-histogram";
import { DelayChart } from "../components/delay-chart";
import { ExportControl } from "../components/export-control";
import { IllustrativeLimitsNotice } from "../components/illustrative-limits-notice";
import { PassengerMetricsPanel } from "../components/passenger-metrics-panel";
import { PlaybackControls } from "../components/playback-controls";
import { PlaybackTimeline } from "../components/playback-timeline";
import { SensitivityChart } from "../components/sensitivity-chart";
import { SpeedSelector } from "../components/speed-selector";
import { TimeOfDayChart } from "../components/time-of-day-chart";
import { useConnectionDistributionStore } from "../store/use-connection-distribution-store";
import { usePlaybackStore } from "../store/use-playback-store";
import { useSensitivityStore } from "../store/use-sensitivity-store";

/**
 * Show the selected run and let users play or seek through its outcomes here.
 * Cancel the cached results request when the run changes or the view closes.
 */
export function ResultsView() {
  const run = usePlaybackStore((state) => state.data);
  const runId = run?.run_id;
  const results = useConnectionDistributionStore();
  // Only simulator runs have a run ID; the bundled mock has no sweep to show.
  const connectionId = usePlaybackStore((state) =>
    state.data?.run_id ? state.selectedConnectionId : null);
  const sensitivity = useSensitivityStore();
  // Bumped by the Retry button so the effect below requests the sweep again.
  const [sensitivityAttempt, setSensitivityAttempt] = useState(0);

  // Cached charts also work for runs without per-passenger playback data.
  useEffect(() => {
    if (!runId) return;
    const controller = new AbortController();
    void useConnectionDistributionStore.getState().load(runId, controller.signal);
    return () => controller.abort();
  }, [runId]);

  useEffect(() => {
    if (!connectionId) return;
    const controller = new AbortController();
    void useSensitivityStore.getState().load(connectionId, controller.signal);
    return () => controller.abort();
  }, [connectionId, sensitivityAttempt]);

  // Key the response to the visible run even before the loading effect runs.
  const currentResults = results.runId === runId ? results : null;
  const currentSensitivity = sensitivity.connectionId === connectionId ? sensitivity : null;
  // Playback keeps its outcomes and totals even if the API evicts the cached histogram.
  const hasPassengerResults = Boolean(run?.passenger_outcomes || run?.passenger_metrics);
  return (
    <>
      <h1 className="view-title">Results</h1>
      <IllustrativeLimitsNotice />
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
      {connectionId && currentSensitivity?.data && (
        <SensitivityChart data={currentSensitivity.data} />
      )}
      {connectionId && currentSensitivity?.error && (
        <p className="panel view-message">
          {currentSensitivity.error}{" "}
          <button
            type="button"
            className="text-button"
            onClick={() => setSensitivityAttempt((attempt) => attempt + 1)}
          >
            Retry
          </button>
        </p>
      )}
      {connectionId && !currentSensitivity?.data && !currentSensitivity?.error && (
        <p className="panel view-message">Loading parameter sensitivity…</p>
      )}
    </>
  );
}
